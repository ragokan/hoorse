#!/usr/bin/env node
// Writes the Android resource values the google-services Gradle plugin makes from google-services.json,
// for the client of one package, so FirebaseOptions.fromResource (HoorsePush.ensureFirebase, and Firebase's
// own init provider) finds them. NSH has no Gradle; run this at package time into a git-ignored file:
//
//   node ext/hoorse-push/android/google-services.mjs ~/.config/hoorse/secrets/google-services.json \
//     android/res/values/google-services.xml com.ragokan.hoorse
//
// It prints no values. Without the json it removes the output, and the app runs without push
// (Push.register() rejects with "Firebase is not configured").
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const [input, output, pkg] = process.argv.slice(2);
if (!input || !output || !pkg) {
  console.error("usage: google-services.mjs <google-services.json> <out.xml> <package>");
  process.exit(2);
}
if (!existsSync(input)) {
  rmSync(output, { force: true });
  console.warn(`no ${input}: ${output} removed, push stays unconfigured`);
  process.exit(0);
}
const json = JSON.parse(readFileSync(input, "utf8"));
const clientOf = (name) => (json.client ?? []).find((c) => c?.client_info?.android_client_info?.package_name === name);
const client = clientOf(pkg);
const source = pkg;
if (!client) {
  console.error(`${input} has no Android client for ${pkg}`);
  process.exit(1);
}
const project = json.project_info ?? {};
const values = {
  google_app_id: client.client_info?.mobilesdk_app_id,
  gcm_defaultSenderId: project.project_number,
  google_api_key: client.api_key?.[0]?.current_key,
  google_crash_reporting_api_key: client.api_key?.[0]?.current_key,
  google_storage_bucket: project.storage_bucket,
  project_id: project.project_id,
  firebase_database_url: project.firebase_url,
  default_web_client_id: (client.oauth_client ?? []).find((o) => o?.client_type === 3)?.client_id,
};
if (!values.google_app_id || !values.gcm_defaultSenderId || !values.google_api_key || !values.project_id) {
  console.error(`${input}: the ${source} client lacks its app id, sender id, API key or project id`);
  process.exit(1);
}
const escape = (value) =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, '\\"').replace(/'/g, "\\'");
const lines = Object.entries(values)
  .filter(([, value]) => value !== undefined && value !== null && value !== "")
  .map(([name, value]) => `    <string name="${name}" translatable="false">${escape(value)}</string>`);
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `<?xml version="1.0" encoding="utf-8"?>\n<!-- Generated from google-services.json (${source}); do not commit. -->\n<resources>\n${lines.join("\n")}\n</resources>\n`, { mode: 0o600 });
console.log(`wrote ${output} (${lines.length} values for ${source})`);
