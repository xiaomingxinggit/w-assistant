# 直播转录 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans. Track each step here.

**Goal** 实现单店和三店同时转录、分场保存和本地复盘。
**Architecture** 复用 ManagedLive 的单店播放器，服务端按场拉取音频，共用本地识别进程。总控下发启停指令，独立查看实时文字与历史。
**Tech Stack** Node.js 22.13+、Windows x64、Electron、Playwright、sherpa-onnx、opencc-js。
**Spec** [三店直播语音转录](../specs/2026-12-19-live-transcription-design.md)

## Global Constraints

仅本机同源操作，不存音频，不上传话术。UI 只用普通空格分隔。基于最新 origin/main 的本地分支，保留用户数据，不发布。

## Review Focus

1. 模型缺失、被截断或损坏时可恢复，无效文件不进入原生库。
2. 三路输入同时识别，单路先停止，尾句只落一次。
3. 预览收起、页面刷新、跳到其他房间均不串音。
4. 重启与意外中断后可查看已完成段落，非本机访问被拒。
5. Windows 便携版和普通 Web 版均可工作，切页不中断。

### Task 1: 本地模型与流式识别

**Files** backend/src/collector/transcription/{model,recognizer,worker}.js、backend/package*.json、backend/tests/transcription_model.test.js、backend/tests/transcription_asr.e2e.js
- [x] 先跑模型测试。校验尺寸相同的坏文件不启用，重新安装可用。真实样音检查两路独立 partial、final 和静音。
- [x] 实现 Model 安装与校验、Recognizer 的 push(id, frame) 和 finish(id)，使用独立子进程和不同流标识，结果为按时间排列的 text、startMs、endMs、final。
- [x] 运行 node --test backend/tests/transcription_model.test.js backend/tests/transcription_asr.e2e.js 验证实际模型。

### Task 2: 单房间音轨

**Files** backend/src/collector/live-preview.js、backend/tests/transcription_audio.e2e.js
- [x] 运行三路不同频率检查，缺少音轨入口时应失败。
- [x] 增加 openAudio(run) 提供 read() 与 close()，校验房间和页面，限制缓冲，不占预览名额。
- [x] 运行 node --test backend/tests/transcription_audio.e2e.js backend/tests/live_preview.e2e.js 验证静音、刷新与关闭。

### Task 3: 会话、保存和本机控制

**Files** backend/src/storage/transcripts.js、backend/src/collector/transcription/sessions.js、backend/src/collector/{commands,server}.js、.gitignore、backend/tests/transcription.test.js
- [x] 先测并发、同一路重复开始、停止收尾、重试、重启和跨域，预期接口不存在。
- [x] 实现 Transcripts 的 create/append/list/read 和 TranscriptionSessions 的 start/stop/view/shutdown，将语音分段持久化，使用本机 /api/control/live-transcription 和私有状态推送。
- [x] 运行 node --test backend/tests/transcription.test.js backend/tests/managed_live.test.js 验证隔离和存档。

### Task 4: 总控与交付

**Files** backend/src/presentation/renderer/{index.html,live-transcription.js,live-transcription.css,live-preview.js,live-preview.css}、backend/src/collector/server.js、backend/tests/{transcription,desktop_package}.e2e.js、README.md、backend/README.md
- [x] 先从总控真实入口测试单店和全部、折叠和历史。缺少按钮时应失败。
- [x] 实现控制、模型状态、结果跟随、复盘搜索与 TXT 导出。每家店一行，复用 live-preview.js 和 live-preview.css 的单店卡片，画面、实时弹幕和主播话术分栏，分别跟随，放大后位置对应。补充安装、使用及测试说明。
- [x] 执行 node --test frontend/tests/*.test.js backend/tests/*.test.js、Chrome E2E、backend 下 npm run build:win 和包内复测。
