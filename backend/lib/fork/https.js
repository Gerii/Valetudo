/*
 * fork: optional HTTPS (see AGENTS.md, "Optional HTTPS").
 *
 * Settings live in their own file, valetudo_https.json, in the same folder as valetudo_config.json
 * (on Dreame/Mova robots: /data/valetudo_https.json). Valetudo only reads it, at startup. Nothing in the
 * API or UI reads or writes it, so the TLS setup can only be changed by someone with SSH access.
 * No file means no HTTPS.
 *
 *   {
 *     "enabled": true,                       required to turn HTTPS on
 *     "port": 443,                           default 443
 *     "certPath": "valetudo_https.crt",      PEM certificate (chain); relative paths are relative to this file's folder
 *     "keyPath": "valetudo_https.key",       PEM private key
 *     "minVersion": "TLSv1.3",               optional, "TLSv1.2" | "TLSv1.3" (Node.js default: TLSv1.2)
 *     "maxVersion": "TLSv1.3",               optional
 *     "ciphers": "TLS_AES_256_GCM_SHA384",   optional OpenSSL cipher list, ":"-separated; TLS 1.3 suites are the TLS_* names
 *     "groups": "X25519MLKEM768:X25519"      optional key exchange groups in order of preference (Node.js: ecdhCurve)
 *   }
 *
 * When enabled, the Valetudo app is served on that port and the plain HTTP port only redirects to it.
 * Any problem (unreadable or invalid file, certificate, key or TLS settings) is logged and Valetudo
 * keeps serving plain HTTP, so a broken setup can't lock you out.
 */
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");

const Logger = require("../Logger");

const FILE_NAME = "valetudo_https.json";
const TLS_VERSIONS = ["TLSv1", "TLSv1.1", "TLSv1.2", "TLSv1.3"];
const KNOWN_KEYS = ["enabled", "port", "certPath", "keyPath", "minVersion", "maxVersion", "ciphers", "groups"];

/**
 * @param {string} host value of the Host header, e.g. "robot.lan:80" or "[fe80::1]:80"
 * @returns {string|undefined} the host without port
 */
function stripPort(host) {
    const match = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(host ?? "");

    return match ? match[1] : undefined;
}

/**
 * Reads and checks valetudo_https.json. Throws on any problem.
 *
 * @param {string} file
 * @param {number} httpPort
 * @returns {{enabled: boolean, port?: number, tlsOptions?: import("https").ServerOptions}}
 */
function loadHttpsConfig(file, httpPort) {
    if (!fs.existsSync(file)) {
        return {enabled: false};
    }

    const config = JSON.parse(fs.readFileSync(file, "utf-8"));
    if (config === null || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("the file must contain a JSON object");
    }
    if (config.enabled !== true) {
        if (config.enabled !== false && config.enabled !== undefined) {
            throw new Error("\"enabled\" must be true or false");
        }

        return {enabled: false};
    }

    const unknown = Object.keys(config).filter(k => {
        return !KNOWN_KEYS.includes(k);
    });
    if (unknown.length > 0) {
        throw new Error(`unknown setting(s): ${unknown.join(", ")}`);
    }

    const port = config.port ?? 443;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("\"port\" must be a number between 1 and 65535");
    }
    if (port === httpPort) {
        throw new Error(`"port" ${port} is already used for HTTP (webserver.port in the main config)`);
    }
    for (const key of ["certPath", "keyPath", "minVersion", "maxVersion", "ciphers", "groups"]) {
        if (config[key] !== undefined && (typeof config[key] !== "string" || config[key].length === 0)) {
            throw new Error(`"${key}" must be a non-empty string`);
        }
    }
    for (const key of ["minVersion", "maxVersion"]) {
        if (config[key] !== undefined && !TLS_VERSIONS.includes(config[key])) {
            throw new Error(`"${key}" must be one of ${TLS_VERSIONS.join(", ")}`);
        }
    }
    if (config.minVersion && config.maxVersion && TLS_VERSIONS.indexOf(config.minVersion) > TLS_VERSIONS.indexOf(config.maxVersion)) {
        // Node.js would accept it, but then no client could ever connect while HTTP redirects to HTTPS
        throw new Error(`"minVersion" ${config.minVersion} is higher than "maxVersion" ${config.maxVersion}`);
    }

    const resolve = (p) => {
        return path.resolve(path.dirname(file), p);
    };

    /** @type {import("https").ServerOptions} */
    const tlsOptions = {
        cert: fs.readFileSync(resolve(config.certPath ?? "valetudo_https.crt")),
        key: fs.readFileSync(resolve(config.keyPath ?? "valetudo_https.key"))
    };
    if (config.minVersion) {
        tlsOptions.minVersion = config.minVersion;
    }
    if (config.maxVersion) {
        tlsOptions.maxVersion = config.maxVersion;
    }
    if (config.ciphers) {
        tlsOptions.ciphers = config.ciphers;
        tlsOptions.honorCipherOrder = true;
    }
    if (config.groups) {
        tlsOptions.ecdhCurve = config.groups;
    }

    return {enabled: true, port: port, tlsOptions: tlsOptions};
}

/**
 * Drop-in replacement for http.createServer(app) in WebServer.js.
 * Returns either a plain http.Server or an object with the two methods WebServer.js uses (listen, close).
 *
 * @param {import("express").Express} app
 * @param {object} webserverConfig the "webserver" section of the main config (for the HTTP port)
 * @param {string} configLocation path of valetudo_config.json; valetudo_https.json is read from the same folder
 * @returns {{listen: (port: number, callback: () => void) => any, close: (callback: () => void) => any}}
 */
function createServer(app, webserverConfig, configLocation) {
    const file = path.join(path.dirname(configLocation), FILE_NAME);

    let httpsConfig;
    let httpsServer;
    try {
        httpsConfig = loadHttpsConfig(file, webserverConfig.port);

        if (httpsConfig.enabled) {
            // Also validates ciphers and groups, and that certificate and key match
            httpsServer = https.createServer(httpsConfig.tlsOptions, app);
        }
    } catch (e) {
        Logger.error(`HTTPS setup in ${file} is invalid: ${e.message}. Serving plain HTTP instead.`);

        return http.createServer(app);
    }

    if (!httpsConfig.enabled) {
        return http.createServer(app);
    }

    const tls = httpsConfig.tlsOptions;
    Logger.info(
        `HTTPS settings from ${file}: minVersion=${tls.minVersion ?? "default"}, maxVersion=${tls.maxVersion ?? "default"}, ` +
        `ciphers=${tls.ciphers ?? "default"}, groups=${tls.ecdhCurve ?? "default"}`
    );

    const httpsPort = httpsConfig.port;
    const redirectServer = http.createServer((req, res) => {
        const host = stripPort(req.headers.host);

        if (!host) {
            res.writeHead(400).end();

            return;
        }

        // 307: temporary and method-preserving. A permanent redirect would be cached by browsers
        // and keep sending them to HTTPS after it has been turned off again.
        res.writeHead(307, {
            "Location": `https://${host}${httpsPort === 443 ? "" : ":" + httpsPort}${req.url}`
        }).end();
    });

    return {
        listen: (port, callback) => {
            httpsServer.listen(httpsPort, () => {
                Logger.info("Webserver HTTPS running on port", httpsPort);
            });

            return redirectServer.listen(port, callback);
        },
        close: (callback) => {
            httpsServer.close(() => {
                redirectServer.close(callback);
            });
        }
    };
}

module.exports = {
    createServer: createServer,
    loadHttpsConfig: loadHttpsConfig,
    FILE_NAME: FILE_NAME
};
