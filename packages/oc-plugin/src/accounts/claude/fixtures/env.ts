export const input = await Bun.stdin.text();
process.stdout.write(
  JSON.stringify({
    pid: process.pid,
    argv: process.argv.slice(2),
    home: process.env.CLAUDE_CONFIG_DIR,
    secureHome: process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR,
    proxyRoot: process.env.CC_PROXY_HOME,
    relay: process.env.CC_PROXY_REMOTE_RELAY,
    apiKeyPresent: process.env.ANTHROPIC_API_KEY !== undefined,
    authTokenPresent: process.env.ANTHROPIC_AUTH_TOKEN !== undefined,
    oauthTokenPresent: process.env.CLAUDE_CODE_OAUTH_TOKEN !== undefined,
    authOverridesPresent: [
      "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
      "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
      "CLAUDE_CODE_USE_ANTHROPIC_AWS",
      "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
      "CLAUDE_CODE_USE_MANTLE",
      "CLAUDE_CODE_USE_GATEWAY",
      "CLAUDE_CODE_HOST_CREDS_FILE",
      "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
      "CLAUDE_CODE_GATEWAY_TOKEN",
      "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
      "CLAUDE_CODE_HOST_AUTH_ENV_VAR",
      "CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH",
    ].some((name) => process.env[name] !== undefined),
    input,
  }),
);
