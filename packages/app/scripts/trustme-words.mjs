// Trustme never says Hoorse (the user's rule): "Hoorse" as a word, not inside an identifier such as HoorseApp, in a built
// Trustme bundle fails scripts/check-release-bundle.mjs. Texts take the app's name from APP_NAME
// (src/core/native/app-channel.ts). The strings below hold the word but no Trustme screen shows them; each says why.

export const NOT_SHOWN_IN_TRUSTME = [
  // core/native/app-channel.ts: APP_NAME's fallback (a Trustme build has its own name) and the Beta's data folder name.
  /appName\?\?[`"']Hoorse[`"']/g,
  /===[`"']Hoorse Beta[`"']/g,
  // features/system/local-daemon/desktop-profile.ts: Hoorse's and the Beta's desktop profiles (Trustme has its own).
  /appName:[`"']Hoorse(?: Beta)?[`"']/g,
  // features/system/local-daemon/local-daemon-native.ts: the fake data folder of headless runs.
  /Application Support\/Hoorse[`"']/g,
  // ui/appearance/provider.tsx: the family name of a font probe that is never drawn.
  /[`"']Hoorse Probe Missing Family[`"']/g,
  // app/screens/welcome.tsx: Hoorse's welcome, which a Trustme build replaces with its sign-in (FIRST_RUN).
  /[`"']Hoorse on GitHub[`"']/g,
];

/** Each "Hoorse" a Trustme bundle would show, with the text around it. */
export function hoorseWords(text) {
  let rest = text;
  for (const string of NOT_SHOWN_IN_TRUSTME) rest = rest.replace(string, "");
  return [...rest.matchAll(/(?<![A-Za-z0-9_$])Hoorse(?![A-Za-z0-9_$])/g)].map((match) =>
    rest.slice(Math.max(0, match.index - 50), match.index + 56).replace(/\s+/g, " "),
  );
}