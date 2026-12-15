# Product

Hoorse gives you a desktop and mobile interface to coding sessions running on your own machines.
You can start work, follow it, answer questions and continue from another device.
A session's changes should also be easy to inspect.
The client is one NSH app for Mac, iPad and Android phone.
[UPDATE.md](../UPDATE.md#installed-identities) owns the permanent installation identities.

## Sessions are the focus

A useful screen helps you understand what a session is doing and decide what to do next. Files,
subagents and automations support that workflow. A familiar feature earns its
place by improving it; familiarity alone is not a requirement.

OpenCode V2 is the only runtime. A session created in its TUI or Desktop belongs in the same list as one
created through Hoorse. hoorse-oc-plugin (oc-plugin) supplies host policy. [Architecture](architecture.md)
owns the boundaries.

## Your environment

Install OpenCode and the plugin on each machine that runs work. Your phone connects directly to the
Hoorse daemon over your network or Tailscale. [Setup](development.md) and
[service modes](opencode.md) describe the choices.

Hoorse requires no hosted Hoorse account or relay. You control the machines, folders and runtime
configuration. Model requests still go to the integrations you configure in OpenCode; a direct
Hoorse connection does not change that model's data handling.

Use [native Agents](opencode.md#agents) with the models that fit the work. The app should keep
host, folder and session identity clear while you move between devices. OpenCode remains useful
without the Hoorse daemon, including local delegation through the plugin.

## A small core

Prefer capabilities that fit together over a separate workflow for every request. New controls
need an understandable place, failure behavior and verification on every affected platform.
Keep the common path approachable without hiding the information needed to operate a server.

The daemon [client API](../packages/client/src/index.ts) and native OpenCode/plugin interfaces let other
clients and automation use the same environment. Add extension points for concrete workflows,
with authority and lifecycle boundaries that remain clear.

Product decisions stay with the maintainer. Ship the smallest useful change, observe it in daily
use, and use that evidence to decide what comes next. [QA](qa.md) describes the evidence bar.
Hoorse is licensed under Apache-2.0 ([LICENSE](../LICENSE)).
