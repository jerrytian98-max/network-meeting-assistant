<p align="center">
  <img src="./src/assets/hearcue.svg" width="76" height="76" alt="Hearcue">
</p>
<h1 align="center">Hearcue · 听弦</h1>
<p align="center">
  <strong>A desktop meeting assistant for live transcripts, in-call suggestions and searchable decisions.</strong>
</p>
<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>
<p align="center">
  <a href="https://github.com/jerrytian98-max/network-meeting-assistant/releases/download/v0.1.10/Hearcue-0.1.10-windows-x64.zip"><strong>Download for Windows x64 (ZIP · 317 MiB)</strong></a>
  · <a href="https://github.com/jerrytian98-max/network-meeting-assistant/releases/tag/v0.1.10">v0.1.10</a>
  · <a href="https://github.com/jerrytian98-max/network-meeting-assistant/releases/download/v0.1.10/Hearcue-0.1.10-SHA256SUMS.txt">SHA-256</a>
  · <a href="https://github.com/jerrytian98-max/network-meeting-assistant/issues">Report an issue</a>
</p>

**“How far can payment success rates fall before we roll back? Who makes that call?”** Hearcue searches past meetings on your computer and sends the relevant excerpts to your chosen model. Follow the answer's references back to the transcript, or listen to the exchange if you saved the recording.

During a call, Hearcue transcribes computer audio and your microphone separately and streams suggestions in a floating window. Afterward, it drafts notes and action items from **what people actually said**. Use the bundled Chinese–English speech model on its own or connect your own AI provider.

[Quick start](#quick-start) · [Walkthrough](#walkthrough) · [Providers](#providers) · [Data and privacy](#data-and-privacy) · [FAQ](#faq) · [Development](#development)

![Hearcue home screen with launch options, microphone and recording switches, and shortcuts](./docs/home.png)

## Quick start

**Windows x64:** Download the portable ZIP above. Extract the entire archive to a writable folder and open **`听弦 · Hearcue.exe`**. Keep the executable with its supporting files. No separate Node.js installation, virtual audio cable or speech model download is required. GitHub's **Source code** archives are for development.

The app interface is in **Simplified Chinese**. This guide includes the labels you will see on screen.

| Goal | Settings → Configuration (设置 → 配置) | From the home screen |
| --- | --- | --- |
| Transcription and playback without cloud credentials | Select **本地 Paraformer** under 语音识别服务, then test the local model (测试本地模型). No chat API key required. | Enable recording (保存会议录音) if needed. Start the assistant (启动助手). |
| Live suggestions and meeting notes | Choose a speech service and a chat model. Enter the provider's API key and test it (测试模型连通性). | Add meeting context (会议背景), then select 启动助手. |
| Discuss documents, screenshots or web pages | Configure a chat model only. Images require a vision-capable model. | Open the overlay only (仅打开悬浮窗). This does not start audio capture. |

1. **Choose what to capture.** Obtain permission first. The microphone switch (识别我的发言) and recording switch (保存会议录音) are independent. Turning off the latter still saves the transcript.
2. **Check your setup.** Startup checks (启动检查) cover the model key, connectivity, speech provider, audio path, screen capture and log directory. The check plays test audio, saves a screenshot and may call paid services. Chat checks may fail if you only configured local transcription.
3. **Try a short session.** Wear headphones, play an authorized speech sample on the computer and say a few words into the microphone. Expand the speech bar at the bottom of the overlay. Look for computer output (对方) and your own speech (我). Select **结束会议** to end the session and open History (历史记录).

> **Local transcription does not make every feature offline.** With a chat model configured, suggestions, summaries and historical Q&A can send text to its provider even when Paraformer handles the audio. No API keys or credits are included.

<details>
<summary>Verify a download or upgrade an existing installation</summary>

Run this in PowerShell from your download folder. Compare the result with the **windows-x64.zip** entry in the SHA-256 file linked above.

```powershell
Get-FileHash -Algorithm SHA256 .\Hearcue-0.1.10-windows-x64.zip
```

Before upgrading, end the meeting, quit Hearcue and back up the active data directory. Extract the new version into a separate folder. If the previous installation used portable storage, copy the backed-up `meeting-assistant-data` folder next to the new executable before launching it. Check your history and settings before removing the old installation.

</details>

## Walkthrough

This example follows a **fictional rollout review**. The screenshots show the actual app with sample conversations and simulated model responses. No real meeting data is shown.

### Before the call: give the assistant a decision to track

Under **设置 → 会议背景**, add an agenda (会议主题与议程) and your role and reference material (我的角色与参考资料). Specify what the group needs to decide:

```text
Agenda: Agree on the initial rollout percentage, monitoring period and rollback authority.
My role: Release lead. I am preparing the dashboard and rollback procedure.
Constraint: No full rollout date has been set. Separate decisions from proposals.
```

Keep reusable preferences in the system prompt (系统提示词), for example: “Start with one sentence I can say out loud, then list risks to clarify.” Update the project-specific background before your next call.

### During the call: follow the conversation in the overlay

Computer output (对方) can trigger a streamed suggestion. The microphone (我) adds context without triggering an answer on its own. **This is source separation, not voice identification.** Everyone speaking through the same computer output shares one label.

![Dark overlay with a manual question about rollout size and rollback criteria, followed by a suggested response](./docs/overlay.png)

| Default | Action | When to use it |
| --- | --- | --- |
| **F1** | Analyze a screenshot | Discuss a chart, slide or prototype. Select and preview a screen or window in Settings first. |
| **F2** | Start, pause or resume | Pausing releases capture devices. Resuming continues the same meeting and recording without inserting silence for the pause. |
| **F3** | Analyze a web page | Use copied text, a link or the visible browser area according to the selected strategy. |
| **F4** | Return home | Ongoing transcription and recording continue. New speech stops triggering automatic suggestions. Select 返回悬浮窗 to resume the overlay. |

Shortcuts are active only while the overlay is open. Reassign them to F1–F12 under **设置 → 悬浮模式**. **F4 does not end the meeting.** To stop capture and review the session, select **结束会议**.

<details>
<summary>What does F3 read? Four ways to provide web content</summary>

| Mode | Behavior |
| --- | --- |
| Auto (自动识别) | Use a copied link or at least 300 characters of copied text. Otherwise, capture the browser view. |
| Prefer clipboard (优先剪贴板) | Accept links or text of any length. Use the screen only when no text is available. |
| Clipboard only (仅剪贴板) | Never take a screenshot. Useful for long documents, selected passages and text-only models. |
| Visible page only (仅网页画面) | Skip the clipboard and capture only the visible browser area. Requires image input. |

Check for private clipboard content before using F3. A fetched link may not expose signed-in or dynamically loaded content, and long pages can be truncated. To discuss an exact passage, copy text you are authorized to share and use Clipboard only.

</details>

### After the call: verify commitments and assign follow-ups

**结束会议** waits for the final audio and transcript writes, then opens **历史记录 → 会议回放** (History → Meeting review). With a working chat model and a nonempty transcript, Hearcue attempts to generate notes and action items.

![Searchable meeting transcript with separate labels for system audio and microphone input](./docs/review.png)

- **Check the wording.** Find a meeting by title or date, then search the transcript (完整转录) for “rollback.” If audio was saved, click a timestamp to start roughly five seconds before recognition finished. This example shows a transcript-only session.
- **Edit the record.** Under 纪要与后续事项, refine the title, decisions and tasks, then save (保存修改). The dashboard has a delivery deadline; the full rollout does not. Keep proposals distinct from commitments.
- **Find the evidence.** Open 历史问答 and choose the selected meeting or all completed meetings. Match citations such as `[S1]` to entries under 查看参考原文. Select a source to revisit the transcript or saved notes.

![An answer about rollback thresholds and authority with a reference to the original meeting](./docs/evidence.png)

Local keyword search selects up to 18 relevant passages. It can miss paraphrases. Try the project name, the original wording or a narrower scope. **No match does not mean the topic never came up.**

## Providers

**Speech recognition** turns audio into text. The **chat model** generates suggestions, analyzes materials, drafts notes and answers questions. Choose them independently. For example, run Paraformer locally and use OpenAI for summaries.

| Speech option | How it works | Requirements |
| --- | --- | --- |
| Local Paraformer | Streaming Chinese and English recognition on your CPU. No audio is sent to a cloud speech service. | Included in the Windows ZIP. Source builds require a separate model download. |
| Alibaba Cloud NLS | Cloud streaming transcription | AppKey and a valid token. Optional AccessKey credentials enable automatic token retrieval. |
| Alibaba Cloud Model Studio (百炼 Fun-ASR) | Real-time cloud recognition with meeting context and optional vocabulary | An API key and Workspace ID for the selected region. Optional Vocabulary ID. |
| DeepSeek ASR | Submits segments after pauses, or roughly every 15 seconds during continuous speech | Uses the saved DeepSeek API key. |

**Chat providers:** MiniMax, OpenAI, OpenRouter, SiliconFlow, DeepSeek and Zhipu AI. Enter the selected provider's API key, refresh the model list or set a model ID under 手动指定模型与其他提供商的密钥. Verify access with the connection test. A successful text response does not establish image support.

- Move the speech response slider (语音响应策略) toward 响应更快 for shorter exchanges or 发言更完整 if pauses split longer questions. This does not remove network or inference latency.
- Computer audio and microphone input use separate speech connections. Enabling both can increase cloud usage. Put standard spellings of names and acronyms in the meeting background. Fun-ASR also supports custom vocabulary.
- Transfer settings with 导出配置 and 导入配置 under 设置 → 配置. An exported configuration contains credentials and **is not a backup of your meetings**.

## Data and privacy

| Data | Storage and transmission |
| --- | --- |
| Audio and transcripts | Stored under `ai-debug-logs/meetings/`. Audio is one mixed mono WAV, 16 kHz, 16-bit, about 115 MB/hour. Meeting text is stored in JSON. |
| Speech recognition | Local recognition runs on the device. Cloud services receive the relevant audio. Fun-ASR may also receive an excerpt of the meeting background. |
| Live suggestions and notes | The selected model receives relevant speech, prompts, questions, context or transcript chunks. Disabling recording does not prevent these requests. |
| Historical Q&A | The model receives your question, retrieved excerpts and up to three recent exchanges in the same scope, not the entire audio library. |
| Images and web content | Even a screenshot preview saves a local image. Analysis sends the selected text or image to the model. Fetching a link also contacts the website. |
| Conversations and diagnostics | Under 历史记录 → AI 对话与日志, conversations are grouped by app launch and searchable by date or text. Exported logs, requests and screenshots may contain sensitive information. |

Portable mode uses `meeting-assistant-data/` next to the executable when writable, otherwise the system user profile. Check the active path under **设置 → 配置 → 配置和日志目录**. **In v0.1.10, 清理日志 (Clear logs) also deletes local recordings, transcripts, notes and screenshots.** Back up anything you need first.

Get permission before capture and follow applicable laws and workplace policies. Share the original ZIP, never a folder you have already used. Keep exported credentials and meeting archives private. When screen sharing, verify the receiving view instead of assuming the window is hidden from every capture tool.

## FAQ

<details>
<summary>I can hear the call but see no text, or I see duplicate speech. What should I check?</summary>

Make sure you started capture rather than just opening the overlay, and that capture is not paused. Play clear speech and run 启动检查 to distinguish capture errors from speech service failures. Check the conferencing app's output device. Select the correct microphone under 音频设置 on the home screen and check OS permissions. Headphones reduce speaker audio leaking back into the microphone.

</details>

<details>
<summary>Transcription works. Why are suggestions, notes or image analysis missing?</summary>

Check the chat model, API key, available credits and region, then run 测试模型连通性. Your own speech does not trigger a reply by itself, and returning home stops automatic suggestions. Empty transcripts skip summarization. After fixing the configuration, regenerate notes under 纪要与后续事项. For screenshots, verify image support and preview the selected source in overlay settings.

</details>

<details>
<summary>Does Hearcue run on macOS?</summary>

The published binary targets Windows x64 only. You can try running from source on macOS. Grant the relevant screen recording, system audio and microphone permissions. System output capture depends on your OS version and device and may require additional audio routing. No equivalent macOS installer is distributed or verified for this release.

</details>

## Development

Use **Node.js 22, npm and Git** in a desktop environment:

```sh
git clone https://github.com/jerrytian98-max/network-meeting-assistant.git
cd network-meeting-assistant
npm ci
npm run dev
```

Alternatively, use `start_meeting_assistant.bat` or `start_meeting_assistant.command`. Git does not include model weights. Download the model in Settings for development. To bundle offline recognition, place the three original model files as described in [model sources and checksums](./resources/local-asr-model/README.txt) before packaging.

| Command | Purpose |
| --- | --- |
| `npm test` | TypeScript checks and tests for speech channels, storage, notes and retrieval |
| `npm run test:desktop` | Also build with Vite and run Electron regression tests with simulated inputs and mocked services |
| `npm run build:win-noadmin -- --publish never` | Build the Windows x64 portable ZIP locally on Windows without publishing |

**Code map:** [App state and UI](./src/App.tsx) · [Speech channels](./src/lib/speech-channel.ts) · [Audio mixing](./src/lib/meeting-recorder.ts) · [Meeting storage](./electron/meeting-store.ts) · [History search](./src/lib/meeting-search.ts) · [Main process and model proxy](./electron/main.ts)

[Product specification (Chinese)](./PRD.md) · [All releases](https://github.com/jerrytian98-max/network-meeting-assistant/releases) · [Report an issue](https://github.com/jerrytian98-max/network-meeting-assistant/issues)

Include your app and OS versions, speech service, chat model, reproduction steps and a redacted error message. Never attach keys, real recordings, unredacted screenshots or full logs.
