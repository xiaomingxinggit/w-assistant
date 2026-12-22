// 改编自 PushCenter 的排班下载组件，授权见 LICENSE-PushCenter.txt。
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static partial class ReadRoster {
    static WindowSignals signals;
    static readonly ManualResetEvent stopped = new ManualResetEvent(false);
    static volatile bool timedOut;

    static void ThrowIfStopped() {
        if (stopped.WaitOne(0)) throw new InvalidOperationException(timedOut ? "钉钉操作超时，已停止。" : "钉钉下载已停止。");
    }

    static void Stop(bool timeout) {
        if (timeout) timedOut = true;
        stopped.Set();
        RestoreWindows();
    }

    static void RestoreWindows() {
        if (documentLayout != null) documentLayout.Dispose();
        if (mainLayout != null) mainLayout.Dispose();
    }

    static void ListenForStop() {
        try { Console.ReadLine(); }
        catch (System.IO.IOException) { }
        Stop(false);
    }

    // 事件只负责提前唤醒。Qt 或 Chromium 未发通知时按原条件轮询，绝不能用一次通知判为成功。
    static bool WaitForState(Func<bool> ready, int timeoutMs, int pollMs) {
        var elapsed = Stopwatch.StartNew();
        while (elapsed.ElapsedMilliseconds < timeoutMs) {
            ThrowIfStopped();
            bool matched = ready();
            ThrowIfStopped();
            int remaining = timeoutMs - (int)elapsed.ElapsedMilliseconds;
            if (remaining <= 0) break;
            if (matched) return true;
            int wait = Math.Min(remaining, pollMs);
            if (signals == null) stopped.WaitOne(wait);
            else signals.Wait(wait);
        }
        return false;
    }

    sealed class WindowSignals : IDisposable {
        delegate void OnEvent(IntPtr hook, uint id, IntPtr window, int obj, int child, uint thread, uint time);
        [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint from, uint to, IntPtr lib,
            OnEvent callback, int pid, uint thread, uint flags);
        [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
        [DllImport("user32.dll")] static extern uint MsgWaitForMultipleObjects(uint count, IntPtr[] handles,
            bool all, uint timeout, uint mask);

        readonly AutoResetEvent signal = new AutoResetEvent(false);
        readonly ManualResetEvent stop = new ManualResetEvent(false);
        readonly Thread pump;

        public WindowSignals(int pid) {
            // 只订阅本次钉钉进程。回调不读内容，也不接触主线程的 UIA 引用。
            if (pid <= 0) throw new ArgumentOutOfRangeException("pid");
            pump = new Thread(() => Listen(pid)) { IsBackground = true };
            pump.Start();
        }

        void Listen(int pid) {
            OnEvent notify = (hook, id, window, obj, child, thread, time) => {
                if (id == 3 || id == 0x8002 || id == 0x8003 || id == 0x8005 ||
                    id == 0x800A || id == 0x800C || id == 0x800E) signal.Set();
            };
            var foreground = SetWinEventHook(3, 3, IntPtr.Zero, notify, pid, 0, 0);
            var controls = SetWinEventHook(0x8002, 0x800E, IntPtr.Zero, notify, pid, 0, 0);
            try {
                var handles = new[] { stop.SafeWaitHandle.DangerousGetHandle() };
                // OUTOFCONTEXT 回调需要在安装钩子的线程上处理消息。句柄先被触发时退出。
                while (MsgWaitForMultipleObjects(1, handles, false, UInt32.MaxValue, 0x04FF) == 1)
                    Application.DoEvents();
            } finally {
                if (controls != IntPtr.Zero) UnhookWinEvent(controls);
                if (foreground != IntPtr.Zero) UnhookWinEvent(foreground);
                GC.KeepAlive(notify);
            }
        }

        public void Wait(int ms) {
            // 折叠密集事件，避免每个字符变化都重新遍历辅助功能树。
            if (WaitHandle.WaitAny(new WaitHandle[] { signal, stopped }, ms) == 0) stopped.WaitOne(Math.Min(20, ms));
        }

        public void Dispose() {
            stop.Set();
            if (pump.Join(500)) {
                stop.Dispose();
                signal.Dispose();
            }
        }
    }
}
