const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { describe, it, beforeEach, afterEach } = require("node:test");

const { loadHttpsConfig, FILE_NAME } = require("../../../lib/fork/https");

describe("fork/https loadHttpsConfig", () => {
    let dir;
    let file;
    const write = (content) => {
        fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    };

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "valetudo-https-"));
        file = path.join(dir, FILE_NAME);
        // Not a valid certificate: loadHttpsConfig only reads the files, https.createServer parses them
        fs.writeFileSync(path.join(dir, "valetudo_https.crt"), "cert");
        fs.writeFileSync(path.join(dir, "valetudo_https.key"), "key");
    });

    afterEach(() => {
        fs.rmSync(dir, {recursive: true, force: true});
    });

    it("is disabled without a file", () => {
        assert.deepStrictEqual(loadHttpsConfig(file, 80), {enabled: false});
    });

    it("is disabled with enabled false or missing", () => {
        write({enabled: false, port: 443});
        assert.deepStrictEqual(loadHttpsConfig(file, 80), {enabled: false});
        write({});
        assert.deepStrictEqual(loadHttpsConfig(file, 80), {enabled: false});
    });

    it("uses defaults and resolves paths relative to the file", () => {
        write({enabled: true});
        const result = loadHttpsConfig(file, 80);

        assert.strictEqual(result.enabled, true);
        assert.strictEqual(result.port, 443);
        assert.strictEqual(result.tlsOptions.cert.toString(), "cert");
        assert.strictEqual(result.tlsOptions.key.toString(), "key");
        assert.strictEqual(result.tlsOptions.minVersion, undefined);
        assert.strictEqual(result.tlsOptions.ecdhCurve, undefined);
    });

    it("passes the TLS settings through", () => {
        write({enabled: true, port: 8443, minVersion: "TLSv1.3", maxVersion: "TLSv1.3", ciphers: "TLS_AES_256_GCM_SHA384", groups: "X25519MLKEM768:X25519"});
        const tls = loadHttpsConfig(file, 80).tlsOptions;

        assert.strictEqual(tls.minVersion, "TLSv1.3");
        assert.strictEqual(tls.maxVersion, "TLSv1.3");
        assert.strictEqual(tls.ciphers, "TLS_AES_256_GCM_SHA384");
        assert.strictEqual(tls.honorCipherOrder, true);
        assert.strictEqual(tls.ecdhCurve, "X25519MLKEM768:X25519");
    });

    const invalid = {
        "broken JSON": "{\"enabled\": true,",
        "an array": [],
        "enabled as a string": {enabled: "true"},
        "an unknown key": {enabled: true, minversion: "TLSv1.3"},
        "port as a string": {enabled: true, port: "443"},
        "port out of range": {enabled: true, port: 70000},
        "port equal to the HTTP port": {enabled: true, port: 80},
        "an invalid TLS version": {enabled: true, minVersion: "TLS1.3"},
        "minVersion above maxVersion": {enabled: true, minVersion: "TLSv1.3", maxVersion: "TLSv1.2"},
        "an empty cipher list": {enabled: true, ciphers: ""},
        "a missing certificate": {enabled: true, certPath: "missing.crt"}
    };
    for (const [name, content] of Object.entries(invalid)) {
        it(`throws for ${name}`, () => {
            write(content);
            assert.throws(() => {
                return loadHttpsConfig(file, 80);
            });
        });
    }
});
