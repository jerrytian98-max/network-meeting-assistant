Network Meeting Assistant portable package

How to use:
1. Extract the entire zip file to a normal user-writable folder, for example Desktop or Documents.
2. Run "网络会议助手.exe".
3. Do not move only the exe file out of the extracted folder. Keep the whole folder together.

Portable data:
- In packaged builds, the app first tries to store settings, browser profile data, tokens, and AI logs in:
  meeting-assistant-data
- This folder is created next to "网络会议助手.exe".
- If the extracted folder is not writable, the app automatically falls back to the Windows user data folder.

Requirements:
- Internet access is required for OpenAI, MiniMax, and Aliyun speech recognition.
- API keys or valid built-in defaults are required for model and speech features.
- Windows system-audio capture is handled by Electron loopback capture and does not require VB-Cable.

Useful files:
- meeting-assistant-data/ai-debug-logs contains screenshots and AI conversation logs.
- If a screenshot answer fails, check the saved JPG in meeting-assistant-data/ai-debug-logs/captures.
