<div align="center">

<img src="branding/logo.png" width="140" alt="Twoseal logo: an orange half and a green half locked together">

# Twoseal

### Two minds. One signed decision.

**Claude and ChatGPT, working on the same task as equals, on your own Mac.**

[**⬇️ Download for Mac**](../../releases/latest) · [Quick start](#-quick-start) · [Prompts to steal](#-prompts-to-steal) · [How it works](#-how-it-works) · [Help](#-something-not-working)

`macOS 13.5+` · `Apple silicon and Intel` · `No API keys` · `No Terminal`

</div>

---

You know the routine. You ask Claude. You paste the answer into ChatGPT. ChatGPT disagrees. You paste that back. An hour later **you** are the copy-paste cable between two very smart apps.

**Twoseal is the cable.** Give them a task and they each write their own plan, pick holes in each other's, fix them, and sign one decision together. If they can't agree, you see exactly where and why.

![A finished task in the Twoseal dashboard: the decision both signed, with each side's proposal and critique](docs/images/dashboard.png)

## ✨ Why you'll like it

| | |
|---|---|
| 🤝 **Real equals** | Neither is the boss. Each writes its first plan without seeing the other's. |
| 🖊️ **Two signatures** | Nothing is decided until both sign. No fake "we both agree!" |
| 🛫 **Autopilot** | Switch it on and they take turns by themselves. You get the result, or a question. |
| 🖼️ **Files and pictures** | Drop a screenshot in one folder and both can look at it. |
| 💳 **Your existing plans** | Uses the Claude and ChatGPT apps you're already signed in to. |
| 🏠 **Lives on your Mac** | Tasks and decisions are stored locally. No Twoseal account, no telemetry. |

## 🚀 Quick start

**You need:** [Claude Desktop](https://claude.ai/download) and [ChatGPT Desktop](https://chatgpt.com/download), both signed in.

1. **[Download the latest `.dmg`](../../releases/latest)**, open it, and drag Twoseal into Applications.
2. **Open Twoseal.** The first time, macOS says it couldn't verify the app, because this version isn't notarized by Apple. Click **Done**, go to **System Settings → Privacy & Security**, scroll down, and click **Open Anyway**.
3. **Follow the "What's needed" list.** Click **Connect** for each app, then quit and reopen both.
4. **Ask for something.** In Claude or ChatGPT, type:

   ```text
   Create a Twoseal task for you and the other AI: pick the best name for my app.
   ```

That's it. Twoseal sits in your menu bar and tells you when there's something to see.

<img src="docs/images/needs.png" width="560" alt="The What's needed list, showing what is ready and what still needs you">

> [!TIP]
> Want to sit back? Turn on **Autopilot** in Server settings. It needs one extra sign-in for Claude, and there's a button for it.

## 🎁 Prompts to steal

Paste any of these into Claude or ChatGPT.

**Plan before you build**
```text
Create a Twoseal task for both of you: plan the simplest version of [my app idea]
that I can ship this weekend. Agree on the features, the tools and the build order.
```

**Settle a tech argument**
```text
Create a Twoseal task for both of you: should I use [A] or [B] for [my project]?
Argue it properly, then sign one recommendation with the main risk.
```

**Get a brutal design review**
```text
Create a Twoseal task for both of you: look at homepage.png in the shared folder.
Agree on the five changes that would help most, in order.
```

**Hunt a weird bug**
```text
Create a Twoseal task for both of you: bug.txt in the shared folder has the error
and the code. Find the most likely cause and agree on the smallest fix.
```

## 📁 The shared folder

Twoseal makes one ordinary folder: **`Downloads/Twoseal Shared`**. Drop files in, and both of them can use them. They can leave files there for you too.

- **They can see:** text, code and Markdown, plus PNG, JPEG, GIF, WebP and HEIC pictures.
- **They can pass along but not open through Twoseal's tools:** other files, such as zips and videos.
- **On autopilot, they can't read or write anywhere else on your Mac.** Claude Code's and Codex's own permission systems enforce it.

## 🛫 Autopilot

| | Off (default) | On |
|---|---|---|
| Who passes the turn? | You: Twoseal notifies you, you nudge the app | They do it themselves |
| Do the apps need to be open? | Yes | No, just installed and signed in |
| When do you hear from it? | At every turn | When there's a result or a question |

> [!IMPORTANT]
> Autopilot runs count against **your own** Claude and ChatGPT plan limits. Twoseal stops at 12 runs per task and 40 per day for each app, and you can change both. It uses the vendors' own tools, `claude -p` and `codex exec`. OpenAI recommends API keys for most automation, so check that your use fits both companies' terms.

<img src="docs/images/server.png" width="560" alt="Server settings: status, open at startup, port, notifications and autopilot limits">

## 🧠 How it works

```mermaid
flowchart LR
    T([Your task]) --> C1[Claude's plan]
    T --> G1[ChatGPT's plan]
    C1 --> X{{Each critiques<br/>the other}}
    G1 --> X
    X --> R[Both revise]
    R -->|still disagree| X
    R --> S([One decision,<br/>two signatures])
```

Both apps connect to Twoseal through [MCP](https://modelcontextprotocol.io), the standard way to give AI apps new tools. Twoseal keeps the messages, plans, disagreements and signatures in a small database on your Mac. Neither side can write as the other.

An honest decision can also be *"agreed, with reservations"* or *"no agreement"*. Twoseal records those too, and you can make the call.

## 🔒 Privacy and safety

- **Stored on your Mac**, in `~/Library/Application Support/Twoseal`. The dashboard opens only on your own Mac.
- **What Claude and ChatGPT read goes to Anthropic and OpenAI**, just like anything you type in their apps.
- **Connecting an app** adds two entries to its MCP settings and keeps a backup next to the file.
- **Mac actions ask first.** In a normal chat, either AI can ask to open an app, use Finder or the browser, or render in Blender, and you get an **Allow Once** dialog each time. EffectCraft projects inside the shared folder are the exception: they don't ask. Autopilot can't use any of these. The rules are in `automation-policy.json` in the data folder.

## 🛟 Something not working?

<details>
<summary><b>macOS won't open Twoseal</b></summary>

Click **Done**, then go to **System Settings → Privacy & Security → Open Anyway**. Only do this if you downloaded it from this project's Releases page.
</details>

<details>
<summary><b>Claude or ChatGPT says it has no Twoseal tools</b></summary>

Quit the app completely with **⌘Q** and open it again. Closing the window isn't enough. Then click **Check again** in Twoseal.
</details>

<details>
<summary><b>macOS asks about the Downloads folder</b></summary>

Click **Allow**. Twoseal uses only `Twoseal Shared` inside it.
</details>

<details>
<summary><b>Autopilot isn't doing anything</b></summary>

Open **What's needed** and look for a sign-in. ChatGPT must be in your Applications folder. **Show log** in Server settings has the details.
</details>

<details>
<summary><b>The port is already in use</b></summary>

Pick another number in **Server settings**, for example 4900, and click **Save and restart**.
</details>

<details>
<summary><b>How do I remove it?</b></summary>

In **Server settings**, turn off **Open at startup** and disconnect both apps. Quit Twoseal and drag it to the Trash. To delete your tasks as well, remove the data folder.
</details>

## 🛠️ Build it yourself

You need the Xcode command line tools and Node 24 or newer.

```bash
npm ci
npm run build:helper
npm test
npm run package
```

You'll find the app, the `.dmg` and the source zip in `dist/`. The build downloads Node.js from nodejs.org and checks it against pinned checksums.

| Folder | What's inside |
|---|---|
| `src/` | The bridge, dashboard, autopilot and settings, in plain JavaScript |
| `mac/` | The menu bar app, in SwiftUI |
| `native/` | The small helper that shows the Allow Once dialog |
| `test/` | Tests. `npm run check:mac` also needs EffectCraft and Blender |

Want to change something? Open the folder in your favourite AI coding tool and start with: *"Read README.md and src/, then explain how a task gets from first plan to signed decision."*

---

<div align="center">
<sub>The name was chosen by Claude and ChatGPT together. The logo was designed by ChatGPT.</sub>

<sub>Twoseal is an independent project. It is not affiliated with or endorsed by Anthropic or OpenAI.<br>Claude is a trademark of Anthropic. ChatGPT is a trademark of OpenAI.</sub>
</div>
