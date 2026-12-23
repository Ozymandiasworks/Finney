using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.Threading;
using FinneyA1Qualification;

namespace FinneyReadPipeTests
{
    public static class OwnershipTests
    {
        sealed class CheckFailure : Exception
        {
            internal CheckFailure(string code) : base(code) { }
        }
        sealed class InjectedFailure : Exception { }
        enum Mode { Inline, Deferred, ThrowBefore, InlineThenThrow, Scheduled, ScheduledThenThrow }
        static Stopwatch overall;
        static Stopwatch currentCase;
        static bool halted;

        static void Check(bool value, string code)
        {
            if (!value) throw new CheckFailure(code);
        }
        static int Remaining()
        {
            long left = Math.Min(60000 - overall.ElapsedMilliseconds, 5000 - currentCase.ElapsedMilliseconds);
            if (left <= 0) throw new CheckFailure("CASE_OR_WHOLE_BUDGET");
            return (int)Math.Min(1500, left);
        }
        static void Await(ManualResetEventSlim gate)
        {
            Check(gate.Wait(Remaining()), "GATE_TIMEOUT");
        }
        static void Throws(Action action)
        {
            bool thrown = false;
            try { action(); } catch (ArgumentException) { thrown = true; }
            catch (InvalidOperationException) { thrown = true; }
            Check(thrown, "EXPECTED_REFUSAL");
        }

        sealed class Ledger
        {
            readonly object sync = new object();
            readonly int[] closes = new int[2];
            readonly int[] reads = new int[2];
            readonly bool[] active = new bool[2];
            readonly List<string> events = new List<string>();
            readonly List<string> violations = new List<string>();
            int sequence;

            int Index(IntPtr handle)
            {
                if (handle == new IntPtr(1001)) return 0;
                if (handle == new IntPtr(1002)) return 1;
                violations.Add("ZERO_STALE_OR_FOREIGN_HANDLE");
                throw new CheckFailure("ZERO_STALE_OR_FOREIGN_HANDLE");
            }
            void Record(int i, string operation)
            {
                events.Add((++sequence).ToString() + ":" + (i + 1001).ToString() + ":" + operation);
            }
            internal void Begin(IntPtr handle)
            {
                lock (sync)
                {
                    int i = Index(handle);
                    if (closes[i] != 0 || active[i] || reads[i] != 0) violations.Add("READ_WITHOUT_EXCLUSIVE_OWNERSHIP");
                    reads[i]++; active[i] = true;
                    Record(i, "worker-owned-drain-entry");
                }
            }
            internal void End(IntPtr handle)
            {
                lock (sync)
                {
                    int i = Index(handle);
                    if (!active[i]) violations.Add("END_WITHOUT_BEGIN");
                    active[i] = false; Record(i, "drain-exit");
                }
            }
            internal void Close(IntPtr handle)
            {
                lock (sync)
                {
                    int i = Index(handle);
                    if (active[i] || closes[i] != 0) violations.Add("CLOSE_WHILE_READING_OR_DUPLICATE");
                    closes[i]++; Record(i, reads[i] == 0 ? "pending-close-attempt" : "worker-close-attempt");
                }
            }
            internal int Closes(int i) { lock (sync) return closes[i]; }
            internal int Reads(int i) { lock (sync) return reads[i]; }
            internal void Verify(int first, int second)
            {
                lock (sync)
                {
                    Check(violations.Count == 0, "LEDGER_OWNERSHIP_ORDER");
                    Check(closes[0] == first && closes[1] == second, "PER_HANDLE_CLOSE_COUNTS");
                    Check(!active[0] && !active[1], "DRAIN_STILL_ACTIVE");
                }
            }
            internal string[] Snapshot() { lock (sync) return events.ToArray(); }
        }

        sealed class Worker : IReadPipeWorker
        {
            readonly Scenario owner;
            readonly Action callback;
            readonly int index;
            int started, invoked;
            internal Thread Thread;
            internal Exception Escaped;
            internal Worker(Scenario owner, Action callback, int index)
            {
                this.owner = owner; this.callback = callback; this.index = index;
            }
            void Call()
            {
                try
                {
                    if (owner.GateCallbacks) Await(owner.ScheduleGate);
                    Check(Interlocked.Exchange(ref invoked, 1) == 0, "TEST_CALLBACK_REPEATED");
                    callback();
                }
                catch (Exception error) { Escaped = error; }
            }
            internal void Fire() { Call(); }
            public void Start()
            {
                Check(Interlocked.Exchange(ref started, 1) == 0, "TEST_WORKER_RESTART");
                owner.Control.Add("start" + index.ToString());
                Mode mode = owner.Modes[index];
                if (mode == Mode.ThrowBefore) throw owner.StartupError;
                if (mode == Mode.Inline || mode == Mode.InlineThenThrow) Call();
                if (mode == Mode.Scheduled || mode == Mode.ScheduledThenThrow)
                {
                    Thread = new Thread(Call) { IsBackground = true };
                    Thread.Start();
                    if (owner.WaitForEntry[index]) Await(owner.Entered[index]);
                }
                if (mode == Mode.InlineThenThrow || mode == Mode.ScheduledThenThrow) throw owner.StartupError;
                if (owner.ProbeBeforeReturn)
                {
                    Check(!owner.Coordinator.Complete, "COMPLETE_BEFORE_START_RETURN");
                    owner.ReturnProbes++;
                }
            }
            public bool IsAlive
            {
                get
                {
                    if (owner.ThrowAlive[index]) throw new InjectedFailure();
                    return Thread != null && Thread.IsAlive;
                }
            }
        }

        sealed class Scenario
        {
            internal readonly Ledger Ledger = new Ledger();
            internal readonly List<string> Control = new List<string>();
            internal readonly List<Worker> Workers = new List<Worker>();
            internal readonly Mode[] Modes = { Mode.Inline, Mode.Inline };
            internal readonly bool[] WaitForEntry = new bool[2];
            internal readonly bool[] ThrowAlive = new bool[2];
            internal readonly ManualResetEventSlim ScheduleGate = new ManualResetEventSlim(false);
            internal readonly ManualResetEventSlim DrainGate = new ManualResetEventSlim(false);
            internal readonly ManualResetEventSlim[] Entered = { new ManualResetEventSlim(false), new ManualResetEventSlim(false) };
            internal readonly InjectedFailure StartupError = new InjectedFailure();
            internal readonly ReadPipeOwnership Coordinator;
            internal int FactoryThrow = -1, FactoryNull = -1, DrainThrow = -1, CloseThrow = -1;
            internal int FactoryCalls, Notifications, ReturnProbes;
            internal bool GateCallbacks, BlockDrains, ErrorThrows, ProbeBeforeReturn, ExpectedFailure;
            internal int ExpectedFirst = 1, ExpectedSecond = 1;

            internal Scenario()
            {
                Coordinator = new ReadPipeOwnership(Drain, Close, Notify, Factory);
            }
            internal void Adopt()
            {
                IntPtr first = new IntPtr(1001), second = new IntPtr(1002);
                Coordinator.Adopt(ref first, ref second);
                Check(first == IntPtr.Zero && second == IntPtr.Zero, "ADOPTION_NOT_TRANSFERRED");
            }
            IReadPipeWorker Factory(Action callback)
            {
                int index = FactoryCalls++;
                Control.Add("factory" + index.ToString());
                if (index == FactoryThrow) throw StartupError;
                if (index == FactoryNull) return null;
                Worker worker = new Worker(this, callback, index);
                Workers.Add(worker);
                return worker;
            }
            void Drain(IntPtr handle, bool standardOutput)
            {
                int i = standardOutput ? 0 : 1;
                Check(handle == new IntPtr(1001 + i), "STREAM_SLOT_SUBSTITUTION");
                Ledger.Begin(handle);
                try
                {
                    Entered[i].Set();
                    if (BlockDrains) Await(DrainGate);
                    if (DrainThrow == i) throw new InjectedFailure();
                }
                finally { Ledger.End(handle); }
            }
            void Close(IntPtr handle)
            {
                Ledger.Close(handle);
                if (handle == new IntPtr(1001 + CloseThrow)) throw new InjectedFailure();
            }
            void Notify()
            {
                Interlocked.Increment(ref Notifications);
                if (ErrorThrows) throw new InjectedFailure();
            }
            internal void StartupFails()
            {
                ExpectedFailure = true;
                Exception observed = null;
                try { Coordinator.Start(); } catch (Exception error) { observed = error; }
                Check(Object.ReferenceEquals(observed, StartupError), "ORIGINAL_STARTUP_EXCEPTION_LOST");
                Check(Coordinator.Failed && !Coordinator.Complete, "STARTUP_FAILURE_NOT_STICKY");
            }
            internal void Cleanup()
            {
                bool joined = true;
                bool failedBefore = Coordinator.Failed;
                try
                {
                    try { Coordinator.Dispose(); }
                    finally
                    {
                        ScheduleGate.Set(); DrainGate.Set();
                        foreach (Worker worker in Workers)
                        {
                            if (worker.Thread != null)
                            {
                                int milliseconds;
                                try { milliseconds = Remaining(); } catch { milliseconds = 1; }
                                if (!worker.Thread.Join(milliseconds)) joined = false;
                            }
                        }
                    }
                    Check(joined, "WORKER_UNOBSERVED_OR_TIMEOUT");
                    foreach (Worker worker in Workers) Check(worker.Escaped == null, "CALLBACK_EXCEPTION_ESCAPED");
                    int firstStart = Control.FindIndex(value => value.StartsWith("start", StringComparison.Ordinal));
                    if (firstStart >= 0) Check(Control.IndexOf("factory1") < firstStart && Control.IndexOf("factory1") >= 0, "WRAPPER_CONSTRUCTION_ORDER");
                    Ledger.Verify(ExpectedFirst, ExpectedSecond);
                    if (failedBefore || ExpectedFailure) Check(Coordinator.Failed && !Coordinator.Complete, "FAILURE_CLEARED_AFTER_CLEANUP");
                }
                finally
                {
                    if (joined)
                    {
                        ScheduleGate.Dispose(); DrainGate.Dispose(); Entered[0].Dispose(); Entered[1].Dispose();
                    }
                }
            }
        }

        sealed class Result
        {
            internal string Id, Failure, CleanupFailure;
            internal bool Passed;
            internal long Milliseconds;
            internal string[] Events;
        }
        static string ErrorCode(Exception error)
        {
            return error is CheckFailure ? error.Message : error.GetType().FullName;
        }
        static void Case(List<Result> results, string id, Action<Scenario> body)
        {
            Result result = new Result { Id = id };
            results.Add(result);
            if (halted || overall.ElapsedMilliseconds >= 60000)
            {
                result.Failure = "UNEXECUTED_AFTER_BLOCKER_OR_WHOLE_BUDGET"; result.Events = new string[0]; return;
            }
            currentCase = Stopwatch.StartNew();
            Scenario scenario = null;
            try { scenario = new Scenario(); body(scenario); }
            catch (Exception error) { result.Failure = ErrorCode(error); }
            finally
            {
                if (scenario != null)
                {
                    try { scenario.Cleanup(); } catch (Exception error) { result.CleanupFailure = ErrorCode(error); halted = true; }
                    result.Events = scenario.Ledger.Snapshot();
                }
                else result.Events = new string[0];
            }
            result.Milliseconds = currentCase.ElapsedMilliseconds;
            if (result.Milliseconds >= 5000 && result.Failure == null) result.Failure = "CASE_BUDGET_EXCEEDED";
            result.Passed = result.Failure == null && result.CleanupFailure == null;
        }
        static void InvalidAdoption(Scenario scenario, IntPtr first, IntPtr second)
        {
            scenario.ExpectedFirst = scenario.ExpectedSecond = 0;
            IntPtr oldFirst = first, oldSecond = second;
            Throws(() => scenario.Coordinator.Adopt(ref first, ref second));
            Check(first == oldFirst && second == oldSecond, "REJECTED_ADOPTION_CHANGED_INPUT");
            Check(!scenario.Coordinator.Complete, "INVALID_ADOPTION_COMPLETE");
        }
        static string Quote(string value)
        {
            if (value == null) return "null";
            return "\"" + value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n") + "\"";
        }

        public static string Run()
        {
            overall = Stopwatch.StartNew(); halted = false;
            List<Result> results = new List<Result>();
            Case(results, "RPO-01-zero-first", s => InvalidAdoption(s, IntPtr.Zero, new IntPtr(1002)));
            Case(results, "RPO-02-zero-second", s => InvalidAdoption(s, new IntPtr(1001), IntPtr.Zero));
            Case(results, "RPO-03-invalid-first", s => InvalidAdoption(s, new IntPtr(-1), new IntPtr(1002)));
            Case(results, "RPO-04-invalid-second", s => InvalidAdoption(s, new IntPtr(1001), new IntPtr(-1)));
            Case(results, "RPO-05-duplicate-handle", s => InvalidAdoption(s, new IntPtr(1001), new IntPtr(1001)));
            Case(results, "RPO-06-repeated-adoption", s => { s.Adopt(); IntPtr a = new IntPtr(2001), b = new IntPtr(2002); Throws(() => s.Coordinator.Adopt(ref a, ref b)); Check(a == new IntPtr(2001) && b == new IntPtr(2002), "READOPTION_CHANGED_INPUT"); });
            Case(results, "RPO-07-disposed-adoption", s => { s.ExpectedFirst = s.ExpectedSecond = 0; s.Coordinator.Dispose(); IntPtr a = new IntPtr(1001), b = new IntPtr(1002); Throws(() => s.Coordinator.Adopt(ref a, ref b)); Check(a == new IntPtr(1001) && b == new IntPtr(1002), "DISPOSED_ADOPTION_CHANGED_INPUT"); });
            Case(results, "RPO-08-dispose-before-start", s => { s.Adopt(); s.Coordinator.Dispose(); Throws(() => s.Coordinator.Start()); Check(s.FactoryCalls == 0 && !s.Coordinator.Complete, "DISPOSE_STARTED_WORK"); });
            Case(results, "RPO-09-factory-first-throw", s => { s.Adopt(); s.FactoryThrow = 0; s.StartupFails(); Check(s.FactoryCalls == 1, "FACTORY_AFTER_FAILURE"); });
            Case(results, "RPO-10-factory-second-throw", s => { s.Adopt(); s.FactoryThrow = 1; s.StartupFails(); Check(s.Control.Count == 2, "START_BEFORE_BOTH_WRAPPERS"); });
            Case(results, "RPO-11-start-first-throw", s => { s.Adopt(); s.Modes[0] = Mode.ThrowBefore; s.StartupFails(); });
            Case(results, "RPO-12-start-second-throw", s => { s.Adopt(); s.Modes[1] = Mode.ThrowBefore; s.StartupFails(); });
            Case(results, "RPO-13-inline-before-return", s => { s.Adopt(); s.ProbeBeforeReturn = true; s.Coordinator.Start(); Check(s.ReturnProbes == 2 && s.Coordinator.Complete && !s.Coordinator.Failed, "INLINE_SUCCESS_STATE"); });
            Case(results, "RPO-14-inline-then-throw", s => { s.Adopt(); s.Modes[0] = Mode.InlineThenThrow; s.StartupFails(); });
            Case(results, "RPO-15-scheduled-then-throw", s => { s.Adopt(); s.Modes[0] = Mode.ScheduledThenThrow; s.GateCallbacks = true; s.StartupFails(); s.Coordinator.Dispose(); s.ScheduleGate.Set(); });
            Case(results, "RPO-16-active-first-second-start-fails", s => { s.Adopt(); s.BlockDrains = true; s.WaitForEntry[0] = true; s.Modes[0] = Mode.Scheduled; s.Modes[1] = Mode.ThrowBefore; s.StartupFails(); s.Coordinator.Dispose(); Check(s.Ledger.Closes(0) == 0 && s.Ledger.Closes(1) == 1, "PARENT_CLOSED_ACTIVE_WORKER"); s.DrainGate.Set(); });
            Case(results, "RPO-17-parent-wins-both", s => { s.ExpectedFailure = true; s.Adopt(); s.GateCallbacks = true; s.Modes[0] = s.Modes[1] = Mode.Scheduled; s.Coordinator.Start(); s.Coordinator.Dispose(); Check(s.Ledger.Closes(0) == 1 && s.Ledger.Closes(1) == 1 && s.Ledger.Reads(0) == 0 && s.Ledger.Reads(1) == 0, "PARENT_WIN_NOT_ESTABLISHED"); s.ScheduleGate.Set(); });
            Case(results, "RPO-18-worker-wins-both", s => { s.Adopt(); s.BlockDrains = true; s.Modes[0] = s.Modes[1] = Mode.Scheduled; s.WaitForEntry[0] = s.WaitForEntry[1] = true; s.Coordinator.Start(); s.Coordinator.Dispose(); Check(s.Ledger.Closes(0) == 0 && s.Ledger.Closes(1) == 0, "ACTIVE_WORKER_HANDLE_CLOSED"); s.DrainGate.Set(); });
            Case(results, "RPO-19-deferred-not-complete", s => { s.Adopt(); s.Modes[0] = s.Modes[1] = Mode.Deferred; s.Coordinator.Start(); Check(!s.Coordinator.Complete, "DEFERRED_FALSE_COMPLETE"); s.Workers[0].Fire(); Check(!s.Coordinator.Complete, "ONE_CALLBACK_FALSE_COMPLETE"); s.Workers[1].Fire(); Check(s.Coordinator.Complete, "DEFERRED_COMPLETION_MISSING"); });
            Case(results, "RPO-20-late-callback-after-dispose", s => { s.Adopt(); s.Modes[0] = s.Modes[1] = Mode.Deferred; s.Coordinator.Start(); s.Coordinator.Dispose(); s.Workers[0].Fire(); s.Workers[1].Fire(); Check(s.Coordinator.Failed && !s.Coordinator.Complete && s.Ledger.Reads(0) == 0 && s.Ledger.Reads(1) == 0, "LATE_CALLBACK_STATE"); });
            Case(results, "RPO-21-drain-throws", s => { s.Adopt(); s.DrainThrow = 0; s.Coordinator.Start(); Check(s.Coordinator.Failed && !s.Coordinator.Complete, "DRAIN_FAILURE_NOT_STICKY"); });
            Case(results, "RPO-22-worker-close-throws", s => { s.Adopt(); s.CloseThrow = 0; s.Coordinator.Start(); Check(s.Coordinator.Failed && !s.Coordinator.Complete, "CLOSE_FAILURE_NOT_STICKY"); });
            Case(results, "RPO-23-pending-close-and-error-throw", s => { s.Adopt(); s.CloseThrow = 0; s.ErrorThrows = true; s.Coordinator.Dispose(); Check(s.Coordinator.Failed && s.Ledger.Closes(1) == 1, "SECOND_PENDING_CLOSE_SKIPPED"); });
            Case(results, "RPO-24-drain-and-error-throw", s => { s.Adopt(); s.DrainThrow = 0; s.ErrorThrows = true; s.Coordinator.Start(); Check(s.Coordinator.Failed && !s.Coordinator.Complete, "ERROR_SINK_MASKED_FAILURE"); });
            Case(results, "RPO-25-start-and-error-throw", s => { s.Adopt(); s.FactoryThrow = 1; s.ErrorThrows = true; s.StartupFails(); });
            Case(results, "RPO-26-repeat-dispose-start", s => { s.Adopt(); s.Coordinator.Start(); int calls = s.FactoryCalls; Throws(() => s.Coordinator.Start()); Check(s.FactoryCalls == calls, "REPEATED_START_FACTORY"); s.Coordinator.Dispose(); s.Coordinator.Dispose(); });
            Case(results, "RPO-27-first-null-worker", s => { s.Adopt(); s.FactoryNull = 0; Throws(() => s.Coordinator.Start()); Check(s.Coordinator.Failed && !s.Coordinator.Complete, "NULL_WORKER_STATE"); });
            Case(results, "RPO-28-second-null-worker", s => { s.Adopt(); s.FactoryNull = 1; Throws(() => s.Coordinator.Start()); Check(s.Coordinator.Failed && !s.Coordinator.Complete, "NULL_WORKER_STATE"); });
            Case(results, "RPO-29-isalive-throws", s => { s.Adopt(); s.Coordinator.Start(); s.ThrowAlive[0] = true; Check(!s.Coordinator.Complete && s.Coordinator.Failed, "ISALIVE_FALSE_SUCCESS"); });
            Case(results, "RPO-30-null-delegates", s => { s.ExpectedFirst = s.ExpectedSecond = 0; Action<IntPtr, bool> d = (h, o) => { }; Action<IntPtr> c = h => { }; Action e = () => { }; Func<Action, IReadPipeWorker> f = a => null; Throws(() => new ReadPipeOwnership(null, c, e, f)); Throws(() => new ReadPipeOwnership(d, null, e, f)); Throws(() => new ReadPipeOwnership(d, c, null, f)); Throws(() => new ReadPipeOwnership(d, c, e, null)); });
            Case(results, "RPO-31-unadopted-start", s => { s.ExpectedFirst = s.ExpectedSecond = 0; Throws(() => s.Coordinator.Start()); Check(s.FactoryCalls == 0 && !s.Coordinator.Complete, "UNADOPTED_STARTED"); });
            Case(results, "RPO-32-second-scheduled-then-throw", s => { s.Adopt(); s.Modes[1] = Mode.ScheduledThenThrow; s.GateCallbacks = true; s.Modes[0] = Mode.Deferred; s.StartupFails(); s.Coordinator.Dispose(); s.ScheduleGate.Set(); });
            Case(results, "RPO-33-background-drain-close-error-throw", s => { s.Adopt(); s.ExpectedFailure = true; s.DrainThrow = 0; s.CloseThrow = 0; s.ErrorThrows = true; s.Modes[0] = s.Modes[1] = Mode.Scheduled; s.WaitForEntry[0] = s.WaitForEntry[1] = true; s.Coordinator.Start(); });
            Case(results, "RPO-34-second-isalive-throws", s => { s.Adopt(); s.Coordinator.Start(); s.ThrowAlive[1] = true; Check(!s.Coordinator.Complete && s.Coordinator.Failed, "SECOND_ISALIVE_FALSE_SUCCESS"); });
            Case(results, "RPO-35-active-scheduled-start-throws", s => { s.Adopt(); s.Modes[0] = Mode.ScheduledThenThrow; s.BlockDrains = true; s.WaitForEntry[0] = true; s.ErrorThrows = true; s.StartupFails(); s.Coordinator.Dispose(); Check(s.Ledger.Closes(0) == 0 && s.Ledger.Closes(1) == 1, "THROWING_START_LOST_WORKER_OWNERSHIP"); s.DrainGate.Set(); });
            int passed = 0;
            StringBuilder json = new StringBuilder("{\"schema\":1,\"kind\":\"MANAGED_COORDINATOR_ONLY\",\"cases\":[");
            for (int i = 0; i < results.Count; i++)
            {
                Result result = results[i]; if (result.Passed) passed++;
                if (i != 0) json.Append(',');
                json.Append("{\"id\":").Append(Quote(result.Id)).Append(",\"passed\":").Append(result.Passed ? "true" : "false");
                json.Append(",\"failure\":").Append(Quote(result.Failure)).Append(",\"cleanupFailure\":").Append(Quote(result.CleanupFailure));
                json.Append(",\"milliseconds\":").Append(result.Milliseconds).Append(",\"events\":[");
                for (int j = 0; j < result.Events.Length; j++) { if (j != 0) json.Append(','); json.Append(Quote(result.Events[j])); }
                json.Append("]}");
            }
            json.Append("],\"total\":").Append(results.Count).Append(",\"passed\":").Append(passed);
            json.Append(",\"failed\":").Append(results.Count - passed).Append(",\"elapsedMs\":").Append(overall.ElapsedMilliseconds);
            json.Append(",\"nativeCalls\":0,\"nativeLaunchInstances\":0,\"accepted\":").Append(passed == 35 && overall.ElapsedMilliseconds < 60000 ? "true" : "false").Append('}');
            return json.ToString();
        }
    }
}
