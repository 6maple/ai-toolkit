"""Run Pi's native RPC against a deterministic local provider."""
import json
import os
import queue
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
from contextlib import contextmanager


@contextmanager
def fixed_service(files, memory):
    svc = subprocess.Popen([shutil.which("node") or "node", str(files / "service-fixture.mjs"), str(memory)],
                           stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8")
    try:
        assert svc.stdout.readline().strip() == "READY", "fixture service failed"
        yield
    finally:
        svc.stdin.close()
        try:
            svc.wait(5)
        except subprocess.TimeoutExpired:
            svc.terminate()
            svc.wait(5)
        assert svc.returncode == 0, svc.stderr.read()


def main():
    files = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory(prefix="carry-pi-", ignore_cleanup_errors=True) as folder:
        root = Path(folder)
        workspace = root / "project"
        workspace.mkdir()
        (workspace / "facts.md").write_text("站会实际为十点。\n", encoding="utf-8")
        (workspace / "handoff.txt").write_text("交接资料原始工具结果。\n", encoding="utf-8")
        (workspace / "new-evidence.txt").write_text("当前阶段新证据。\n", encoding="utf-8")
        (workspace / "guarded.txt").write_text("受限夹具明文。\n", encoding="utf-8")
        (workspace / "AGENTS.md").write_text("Carry SDK 项目指令夹具。\n", encoding="utf-8")
        image = {
            "type": "image",
            "mimeType": "image/png",
            "data": "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFUlEQVR4nGNgKFhAGhrVMKph+GoAAPthEBCZsdUlAAAAAElFTkSuQmCC",
        }
        memory = root / "memory"
        env = dict(os.environ, PI_CODING_AGENT_DIR=str(root / "agent"), CARRY_PI_MEMORY_ROOT=str(memory), PI_OFFLINE="1")
        command = [shutil.which("pi") or "pi", "--mode", "rpc",
                   "-e", str(files / "offline-model.ts"), "-e", str(files.parent / "index.ts"),
                   "--provider", "carry-offline", "--model", "fixed"]
        with fixed_service(files, memory), (root / "stderr.txt").open("w+", encoding="utf-8") as stderr:
            process = subprocess.Popen(command, cwd=workspace, env=env, stdin=subprocess.PIPE,
                                       stdout=subprocess.PIPE, stderr=stderr, encoding="utf-8", bufsize=1)
            incoming = queue.Queue()
            events = []

            def read():
                for line in process.stdout:
                    try:
                        incoming.put(json.loads(line))
                    except json.JSONDecodeError:
                        incoming.put({"text": line.rstrip()})
                incoming.put(None)

            threading.Thread(target=read, daemon=True).start()

            def send(command_type, **fields):
                index = send.index
                send.index += 1
                process.stdin.write(json.dumps(dict(type=command_type, id=str(index), **fields), ensure_ascii=False) + "\n")
                process.stdin.flush()
                return str(index)

            send.index = 0

            def wait(predicate, start=0):
                deadline = time.monotonic() + 15
                for event in events[start:]:
                    if predicate(event):
                        return event
                while True:
                    event = incoming.get(timeout=max(0.1, deadline - time.monotonic()))
                    if event is None:
                        raise RuntimeError("Pi RPC unexpectedly closed")
                    events.append(event)
                    if predicate(event):
                        return event
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Expected Pi event did not arrive")

            def request(command_type, **fields):
                identifier = send(command_type, **fields)
                response = wait(lambda event: event.get("type") == "response" and event.get("id") == identifier)
                assert response["success"], response
                return response.get("data")

            def message(kind, phrase, start):
                event = wait(lambda event: event.get("type") == "message_end"
                             and (event.get("message", {}).get("customType") in {"carry-error", "carry-memory-error"}
                                  or (event.get("message", {}).get("customType") == kind
                                      and phrase in json.dumps(event["message"]["content"], ensure_ascii=False))), start)
                assert event["message"]["customType"] == kind, event["message"]["content"]
                return event

            def assistant(phrase, start):
                return wait(lambda event: event.get("type") == "message_end"
                            and event.get("message", {}).get("role") == "assistant"
                            and phrase in json.dumps(event["message"]["content"], ensure_ascii=False), start)

            def recognition(phrase, start):
                event = wait(lambda event: event.get("type") == "message_end"
                             and event.get("message", {}).get("toolName") == "carry_run", start)
                result = event["message"]
                assert not result["isError"] and phrase in json.dumps(result["content"], ensure_ascii=False), result

            try:
                model = request("get_state")["model"]
                assert model["provider"] == "carry-offline", f"Wrong test provider: {model.get('provider')}"
                commands = request("get_commands")["commands"]
                assert any(command["name"] == "carry" for command in commands), commands
                start = len(events)
                request("prompt", message="记录初始约定：使用二十四小时制。", images=[image])
                assistant("普通对话", start)
                start = len(events)
                request("prompt", message="核查交接资料。")
                assistant("交接资料已查。", start)
                request("prompt", message="/carry")
                for ix, phrase in enumerate(["我们做个排班确认工具，先聊方案。", "不对，主管换班。", "只做确认页。"]):
                    start = len(events)
                    identifier = send("prompt", message=phrase, **({"images": [image]} if ix == 0 else {}))
                    if ix == 1:
                        ask = wait(lambda event: (event.get("type") == "extension_ui_request"
                                   and event.get("method") == "input") or
                                   (event.get("type") == "message_end" and
                                    event.get("message", {}).get("toolName") == "carry_run"), start)
                        assert ask.get("method") == "input", ask.get("message", {}).get("content")
                        assert "谁可以代为换班" in ask["title"]
                        follow_up = send("follow_up", message="换班单上要显示主管。")
                        process.stdin.write(json.dumps(dict(type="extension_ui_response", id=ask["id"], value="只有值班主管。"),
                                                       ensure_ascii=False) + "\n")
                        process.stdin.flush()
                    recognition(phrase, start)
                    assert wait(lambda event: event.get("id") == identifier and event.get("type") == "response")["success"]
                    wait(lambda event: event.get("type") == "agent_settled", start)
                    if ix == 1:
                        assert wait(lambda event: event.get("id") == follow_up and event.get("type") == "response")["success"]
                        carry_results = [json.dumps(event["message"]["content"], ensure_ascii=False) for event in events[start:]
                                         if event.get("type") == "message_end" and event.get("message", {}).get("toolName") == "carry_run"
                                         and not event["message"]["isError"]]
                        assert any("换班单上要显示主管。" in result for result in carry_results), carry_results
                    if ix == 0:
                        nested = {event["toolName"] for event in events[start:] if
                                  event.get("type") == "tool_execution_start" and event.get("parentToolCallId")}
                        assert nested == {"read", "find"}, nested
                print("Pi RPC 认知：继承前文和附件、父会话工具拦截与替换、阶段回查、三轮纠正和原生问答")
                print("Pi RPC 连续发送：提问期间排入的后续委托使用自己的原话单独认知")

                start = len(events)
                request("prompt", message="刚才那个记一下。")
                recognition("刚才那个记一下。", start)
                message("carry-memory-result", "已保存长期记忆", start)
                wait(lambda event: event.get("type") == "agent_settled", start)
                topic, = memory.glob("projects/*/topics/schedule.md")
                assert topic.read_text(encoding="utf-8") == "排班工具只做确认页。\n"

                start = len(events)
                request("prompt", message="测试未调用入口。")
                message("carry-error", "本轮未调用认知入口", start)

                request("prompt", message="/carry")
                start = len(events)
                request("prompt", message="记一下：站会时间为九点。")
                assistant("已受理长期记忆请求", start)
                message("carry-memory-result", "已保存长期记忆", start)
                stored, = memory.glob("projects/*/MEMORY.md")
                assert stored.read_text(encoding="utf-8") == "站会时间为九点。\n"

                assert not request("new_session")["cancelled"]
                start = len(events)
                request("prompt", message="站会几点？")
                assistant("已核实，最新站会时间为十点。", start)
                start = len(events)
                request("prompt", message="记一下：站会时间为十点。")
                assistant("已受理长期记忆请求", start)
                message("carry-memory-result", "已保存长期记忆", start)
                assert stored.read_text(encoding="utf-8") == "站会时间为十点。\n"
                print("Pi RPC 记忆：引用前文、明确保存、跨会话读取、核对现状、修订回写")

                start = len(events)
                request("prompt", message="记一下：以后都用中文。")
                assistant("已受理长期记忆请求", start)
                message("carry-memory-result", "已保存长期记忆", start)
                assert (memory / "global" / "USER.md").read_text(encoding="utf-8") == "以后都用中文。\n"
            except Exception:
                stderr.seek(0)
                print(stderr.read())
                for event in events[-15:]:
                    print(json.dumps(event, ensure_ascii=False)[:1000])
                raise
            finally:
                process.stdin.close()
                try:
                    process.wait(5)
                except subprocess.TimeoutExpired:
                    process.terminate()
                    process.wait(5)

        other = root / "other-project"
        other.mkdir()
        result = subprocess.run([command[0], *command[3:], "--no-session", "-p", "检查记忆作用域。"],
                                cwd=other, env=env, encoding="utf-8", capture_output=True, timeout=20)
        assert result.returncode == 0 and "全局偏好可用，项目记忆独立。" in result.stdout, result
        print("Pi 新项目：全局偏好可用，项目记忆相互隔离")


if __name__ == "__main__":
    main()
