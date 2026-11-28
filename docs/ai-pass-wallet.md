# AI Pass wallet

On a configured Dyad desktop build, open Settings, then Model Providers. Select
Connect AI Pass, approve the wallet connection in your browser, and choose an
AI Pass model in the model picker. Selecting one sends that model's requests
through your wallet. You can disconnect at any time in Model Providers.

## Configure the client

Dyad maintainers can paste this into their coding agent and approve setup
through their own AI Pass account.

> Follow the [AI Pass integration skill](https://aipass.one/skills/aipass-integration/SKILL.md)
> to register a public desktop OAuth client named Dyad. Use authorization code
> with PKCE S256, scope `api:access`, and the exact callback
> `http://127.0.0.1:43131/auth/aipass/callback`. Guide me through approval in
> my AI Pass account. Set the resulting public client ID as
> `VITE_AIPASS_CLIENT_ID` in the desktop packaging environment.
> Ask before making a live paid request.

Set `VITE_AIPASS_CLIENT_ID` before packaging to make the provider available
in distributed desktop builds. For development, launch Dyad with
`AIPASS_CLIENT_ID` set in the shell or the desktop repo's local `.env`.
OAuth tokens stay in Electron main and use OS-backed encryption on disk.
