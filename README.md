# 网络会议助手

网络会议助手是一款 Electron + React 桌面应用，用于网络会议中的实时语音转写、问题识别、AI 回答建议、网页内容识别、屏幕题目识别和历史记录复盘。

## 核心能力

- 采集 Windows 系统输出音频，并使用阿里云语音服务实时转写。
- 将短时间内的后续语句合并为完整问题。
- 支持 MiniMax 与 OpenAI 模型，统一使用流式输出。
- 支持手动输入问题并发送给当前模型。
- 支持截图识别、当前网页识别、URL 抓取和剪贴板全文识别。
- 支持主界面与悬浮模式。
- 支持会议背景、议题、个人或团队资料和自定义系统提示词。
- 保存 AI 对话、截图和启动会话，支持历史记录搜索、命名、导出和清理。
- 支持本地配置导入与导出。

## 技术栈

- Electron 29
- React 18
- TypeScript
- Vite 5
- 阿里云 NLS
- OpenAI / MiniMax
- RecordRTC

## 项目结构

```text
network-meeting-assistant/
  electron/
    main.ts              Electron 主进程、截图、模型代理、日志和窗口控制
    preload.ts           安全 IPC 桥接
  src/
    App.tsx              主业务与界面编排
    components/          转写、回答和状态组件
    hooks/               本地持久化 hooks
    lib/                 Markdown 渲染
    styles/              设计 token
    index.css            全局界面样式
    main.tsx             React 入口
    vite-env.d.ts        IPC 类型定义
  package.json
  start_meeting_assistant.bat
  start_meeting_assistant.command
```

## 本地启动

Windows：

```powershell
start_meeting_assistant.bat
```

或：

```powershell
npm install
npm run dev
```

macOS：

```bash
chmod +x start_meeting_assistant.command
./start_meeting_assistant.command
```

## 验证命令

```powershell
npx tsc --noEmit
npm run dev
```

只有明确需要发布时才运行：

```powershell
npm run build
```

## 本地数据

开发模式使用 Electron 默认用户数据目录。打包后优先使用可执行文件旁的：

```text
meeting-assistant-data/
```

其中包含浏览器配置、本地设置、Token 状态和 `ai-debug-logs`。配置和日志可能含敏感信息，不应提交或公开分享。

## 主要界面

- 首次启动检查
- 配置
- 系统提示词
- 会议上下文
- 历史记录
- 实时转录
- AI 回答
- 屏幕题目识别
- 网页题目识别
- 悬浮模式

## 默认回答策略

模型以真实会议参与者的视角回答。简单问题直接简短回答；复杂问题先总结，再按要点展开，并尽量提供场景、取舍、行动和结果等细节。

## 注意事项

- 截图图片输入目前需要 OpenAI 的图像理解模型。
- 网页文本识别可使用当前选择的 MiniMax 或 OpenAI 模型。
- macOS 系统输出音频受系统权限和音频设备能力限制。
- 任何 API Key、访问密钥和会议资料都应仅保存在本机配置中。
