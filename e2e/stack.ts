// Every address of the stack under test, and the only file of the specs that may name one (src/test/e2e-parts.test.ts).
// compose.dev.yaml publishes its ports from the same variables, and global-setup.ts asks Docker whether they are this
// project's: a second stack on the machine is never talked to by mistake.
const { BASE_URL, WEB_PORT = "3001", FAKE_ADS_PORT = "3002", IMAPS_PORT = "3994" } = process.env;

/** Another target than a local stack, e.g. production for the smoke specs. */
export const REMOTE = BASE_URL !== undefined;
export const APP = BASE_URL ?? `http://localhost:${WEB_PORT}`;
/** The app as its neighbours in the network reach it. */
export const APP_INSIDE = "http://web:3000";
export const FAKE = `http://127.0.0.1:${FAKE_ADS_PORT}`;
/** The fake server as the app in its container reaches it. */
export const FAKE_INSIDE = "http://fake-ads:3002";
export const IMAPS = { host: "127.0.0.1", port: Number(IMAPS_PORT) };
/** Published port by service and port inside: what `docker compose port` must answer. */
export const PUBLISHED = [["web", "3000", WEB_PORT], ["fake-ads", "3002", FAKE_ADS_PORT], ["greenmail", "3993", IMAPS_PORT]];
/** Where an AI assistant waits for its sign-in: no server, the specs answer for it. */
export const ASSISTANT = "http://localhost:53999";
