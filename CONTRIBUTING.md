# Contributing

Bug reports, fixes and reports about other diffuser models are welcome.

## How this project is maintained

This project is actively maintained with agentic AI. AI agents write and change the code, tests and documentation, handle issues and pull requests, and prepare releases, directed by a human maintainer. Not every line has been reviewed by a person.

By using or contributing to this project you accept that, and you use it at your own risk. See the [disclosure in the README](README.md#ai-disclosure-and-risk).

You may use AI for your contributions too. You're responsible for what you submit, so test it, and say in the pull request what you tested and what you didn't.

## Reporting a problem

Read [Troubleshooting](README.md#troubleshooting) first. Then open an issue with:

- the diffuser's model
- the computer and system Homebridge runs on, and how it was installed (Raspberry Pi image, Linux package, Docker and so on). The plugin was built and tested mainly on a Raspberry Pi, so [other systems](README.md#tested-systems) are a likely cause of problems
- the versions of Homebridge, Node and this plugin
- the plugin's lines from the Homebridge log, with debug logging on
- the output of `aromadd-check "NAME"`

Remove anything private first, such as addresses, serial numbers and the diffuser's PIN. Report security problems through **Security > Report a vulnerability** on GitHub, not in a public issue.

## Making a change

You need Node 22, 24 or 26.

```bash
npm install
npm test                  # simulated diffuser, no Bluetooth
scripts/test-install.sh   # installs the package and loads it in Homebridge
```

Please keep to these:

- **Be careful with real diffusers.** `npm test` and `aromadd-check` never spray. Any command that starts with byte `57` can, so only send those to a diffuser you own, while you're there.
- **Keep it generic.** No personal details in code, tests, examples or commit messages.
- **No trigger logic.** When to spray is up to Apple Home automations.
- **Add a test** for each behavior you change. `lib/native.js` (Bluetooth on Mac and Windows) has no automated tests yet, so if you change it, say how you tested it. Tests for it are very welcome.
- **Treat Bluetooth data as untrusted.** Anyone nearby can imitate a diffuser.

`CLAUDE.md` has the protocol and design notes, for people and AI agents alike.

By contributing, you agree that your contribution is under the [MIT license](LICENSE).

## Pull requests

1. For anything bigger than a small fix, open an issue first, so we can agree on it before you spend time on it.
2. Fork the repository and open a pull request against `main`. Keep it to one change.
3. Start the title with one of the prefixes below, such as `fix: retry when the adapter is busy`. The pull request becomes a single commit with that title, and the title decides the release.
4. Tests must pass. For new contributors, a maintainer has to start them.

A maintainer reviews and merges, possibly with an AI agent's help. Nothing is merged automatically.

## Versions and releases

Releases are automatic and follow [Conventional Commits](https://www.conventionalcommits.org):

| Title starts with | Release | Example |
|---|---|---|
| `fix:` | patch | 0.0.1 to 0.0.2 |
| `feat:` | minor | 0.0.1 to 0.1.0 |
| `feat!:` or `fix!:` | major | 0.0.1 to 1.0.0 |
| `docs:`, `test:`, `ci:`, `chore:`, `refactor:` | none | |

Use `!` only when people have to change something after updating, such as their settings.

When a change reaches `main` and all tests pass, GitHub Actions commits the new version to `package.json`, publishes it to npm and creates a GitHub release with notes. Never change the version by hand. Maintainers can publish a beta by pushing to the `beta` branch.

Pull requests are tested but never published, not even as a beta or release candidate: anyone can open one, and a published build runs on people's home systems. To try one, read the changes, check it out and run `scripts/pi-sync.sh` (only for Homebridge's Raspberry Pi image or Linux package).
