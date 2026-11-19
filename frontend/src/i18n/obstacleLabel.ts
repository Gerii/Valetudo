/*
 * i18n fork (see AGENTS.md): obstacle labels on the map.
 *
 * The map parsers send labels like "Chair (93%)" or "Unknown ID 123 (40%)": a name from a vendor
 * lookup table plus the detection confidence. Only the name is looked up in the backend dictionary.
 * Dictionary only: the map is drawn synchronously, so there is no time to wait for Bergamot.
 * Unknown names stay English.
 */
import {translateBackendSync} from "./translateBackend";

const LABEL_REGEX = /^(.*) \((\d+)%\)$/;

export function translateObstacleLabel(label: string | undefined): string | undefined {
    if (!label) {
        return label;
    }
    const match = LABEL_REGEX.exec(label);

    if (!match) {
        return translateBackendSync(label) ?? label;
    }

    const name = translateBackendSync(match[1]);

    // German puts a space before "%". Untouched if there is no translation (and in the English build).
    return name !== undefined ? `${name} (${match[2]} %)` : label;
}
