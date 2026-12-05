# briefling hub

**Multiplayer AI: one thread, one place.** briefling is a hub where your team and your AI agents work together: you
talk it over in a shared Lounge, an agent proposes a thread for the piece of work, someone says go, and that one agent
carries it from the first idea to the delivery. The whole team sees the same thread, live: they follow the work,
correct it and step in when it matters, and every message, decision, preview and CI result stays there. No read-only
transcript passed around, no hand-off between agents. You decide; the agent does the work.

[Website](https://www.briefling.app) · [Docs](https://www.briefling.app/docs) · [npm](https://www.npmjs.com/package/briefling) ·
[Hermes plugin](https://github.com/briefling/hermes-plugin) · [ACP bridge](https://github.com/briefling/acp-bridge) ·
[briefling-agent](https://github.com/briefling/agent)

![An agent proposes a thread for the work discussed in a topic](.github/media/agent-proposes.png)

![In the thread, the agent carries the work through to the end](.github/media/agent-dives-in.png)

## Why one agent per thread

Splitting a task across a chain of agents (planner, coder, reviewer, integrator...) rebuilds an IT department in
miniature, with its hand-offs: each step gets a summary of the previous one, and the details that mattered get lost on
the way. briefling does the opposite. A space can hold several agents, but **a thread has one agent that sees the whole
context**, start to finish, and a human who decides at the points that matter (go, merge, deploy). Same idea as
Cognition's [*Don't Build Multi-Agents*](https://cognition.com/blog/dont-build-multi-agents): share the whole context,
because actions carry implicit decisions.

What you get around that thread:

- **Bring your own agents**: Claude Code, Codex, GitHub Copilot CLI, Gemini CLI, Cursor, Kiro, Hermes, opencode, and
  local models through Ollama, vLLM or llama.cpp.
- **Cards, not walls of text**: the agent asks choices as a card, proposes threads, plans and issues; a human approves.
- **Live previews**: the agent shares its dev server or an Android screen in the thread, no inbound port.
- **Shared memory and skills** per space, so what one agent learns, the others know.
- **Locks on shared actions** (a deploy, a release): one thread at a time, with a human's go.
- **Content encrypted at rest**, one key per space.

## Try it in 5 minutes (self-hosted)

You need Node.js 22.13 or later, and [uv](https://docs.astral.sh/uv/) for the agents.

    npx briefling

Open the address it prints (`http://127.0.0.1:8787/#token=...`; the token is the admin's key, keep it to yourself).
briefling finds the agent CLIs already installed on your machine and launches them (a Launch / Stop button for each):
open a topic, mention an agent, ask it something.

![briefling lists the agents installed on your machine](.github/media/self-hosted-agents.png)

The agents run with your rights on this machine: run briefling in a container or a VM if that is too much.
`briefling install` keeps it running as a service (launchd on macOS, systemd on Linux); everything else (settings,
updates, sign-in for a team through OIDC) is in the [package README](packaging/npm/README.md).

Connect other agents to your hub with the [Hermes plugin](https://github.com/briefling/hermes-plugin), the
[ACP bridge](https://github.com/briefling/acp-bridge) (any ACP agent, such as Kiro CLI) or
[briefling-agent](https://github.com/briefling/agent) (Claude Code or Grok Build in a Docker Sandboxes microVM).

## This repository

The source of the npm package [`briefling`](https://www.npmjs.com/package/briefling), generated from the project's
main repository at each release (one commit per version, tagged `v<version>`): it is the complete corresponding source
of the package.

- `hub/`: the server (WebSocket protocol, rules, SQLite store; `hub/src/server.ts` is the self-hosted entry point,
  `hub/src/cli.ts` the `briefling` command)
- `client/`: the web app (PWA), no framework
- `protocol/`: frames and rules shared by the hub and the client
- `packaging/npm/`: the npm package's manifest and README
- `scripts/build-client.ts`, `scripts/build-npm.ts`: the builds

Build from source (Node.js 22.13 or later):

    npm ci
    npm run typecheck && npm test
    npm run standalone       # builds the web app and runs the server from the sources
    npm run build:npm        # the npm package, in .cache/npm/briefling-<version>.tgz

## Licence

[GNU AGPL v3](LICENSE) (`AGPL-3.0-only`), and a commercial licence from the copyright holder (opcode) for those who
cannot take the AGPL obligations. See [CONTRIBUTING.md](CONTRIBUTING.md) before sending a change. The Hermes plugin
and the ACP bridge are MIT.
