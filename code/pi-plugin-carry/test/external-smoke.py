"""Exercise Pi 1.8.0's real RPC with a local fixed provider and an independent queue."""
import json
import os
import queue
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time

def main():
    files=Path(__file__).resolve().parent
    service=(files.parent.parent/"carry-memory-service"/"src"/"service.mjs").as_uri()
    with tempfile.TemporaryDirectory(prefix="carry-pi-external-",ignore_cleanup_errors=True) as folder:
        root=Path(folder)
        workspace=root/"project";workspace.mkdir()
        memory=root/"memory"
        env=dict(os.environ,PI_CODING_AGENT_DIR=str(root/"agent"),CARRY_PI_MEMORY_ROOT=str(memory),PI_OFFLINE="1")
        # This deterministic service uses the actual queue and publication
        # pipeline. The model endpoint is deliberately replaced with a fixture.
        script=f"""import {{openService}} from {json.dumps(service)};
import {{writeFile}} from 'node:fs/promises';
import {{existsSync}} from 'node:fs';
import {{join}} from 'node:path';
import {{setTimeout as sleep}} from 'node:timers/promises';
const root=process.argv[1];
let runs=0;
const service=await openService(root,{{async run({{record,scope,materialsPath}}){{
  if(record.host!=='pi'||!record.native||!(record.kind==='explicit'&&record.text==='记一下：站会时间为九点。'||record.kind==='note'&&record.text==='测试确认的长期经验'&&record.native.originalText==='已核实测试经验。'))throw Error('invalid Pi material');
  runs++;
  await writeFile(join(scope.project.directory,'MEMORY.md'),'站会时间为九点。\\n','utf8');
  return {{session:'fixture',report:'已保存长期记忆 fixture'}};
}}}});
console.log('READY');
let done=false;process.stdin.resume();process.stdin.on('end',()=>done=true);
try{{while(!done){{if(existsSync(join(root,'allow-fixture')))await service.cycle();await sleep(100)}}}}finally{{service.close();console.log('RUNS='+runs);}}
"""
        svc=subprocess.Popen([shutil.which("node") or "node","--input-type=module","-e",script,str(memory)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,encoding="utf-8")
        pi=None
        try:
            assert svc.stdout.readline().strip()=="READY"
            command=[shutil.which("pi") or "pi","--mode","rpc","-e",str(files/"offline-model.ts"),"-e",str(files.parent/"index.ts"),"--provider","carry-offline","--model","fixed"]
            with (root/"pi-stderr.txt").open("w+",encoding="utf-8") as stderr:
                pi=subprocess.Popen(command,cwd=workspace,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=stderr,encoding="utf-8",bufsize=1)
                incoming=queue.Queue();events=[]
                def read():
                    for row in pi.stdout:
                        try:incoming.put(json.loads(row))
                        except json.JSONDecodeError:incoming.put({"text":row})
                    incoming.put(None)
                threading.Thread(target=read,daemon=True).start()
                def wait(predicate,start=0):
                    for e in events[start:]:
                        if predicate(e):return e
                    deadline=time.monotonic()+20
                    while time.monotonic()<deadline:
                        e=incoming.get(timeout=max(.1,deadline-time.monotonic()))
                        if e is None:raise RuntimeError("Pi RPC closed")
                        events.append(e)
                        if predicate(e):return e
                    raise TimeoutError("Pi RPC result missing")
                def request(kind,**fields):
                    identifier=str(len(events))+"-"+str(time.monotonic_ns())
                    pi.stdin.write(json.dumps(dict(type=kind,id=identifier,**fields),ensure_ascii=False)+"\n");pi.stdin.flush()
                    e=wait(lambda x:x.get("type")=="response" and x.get("id")==identifier)
                    assert e["success"],e
                    return e.get("data")
                try:
                    state=request("get_state")
                    assert state["model"]["provider"]=="carry-offline"
                    start=len(events)
                    request("prompt",message="记一下：站会时间为九点。")
                    tool=wait(lambda e:e.get("type")=="message_end" and e.get("message",{}).get("toolName")=="carry_remember",start)
                    assert not tool["message"]["isError"] and "已受理长期记忆请求" in json.dumps(tool["message"]["content"],ensure_ascii=False),tool
                    wait(lambda e:e.get("type")=="agent_settled",start)
                    original=request("get_state")["sessionFile"]
                    assert original
                    assert not request("new_session")["cancelled"]
                    closed_start=len(events)
                    (memory/"allow-fixture").write_text("go",encoding="utf-8")
                    deadline=time.monotonic()+10
                    while not list((memory/"receipts").glob("*.json")) and time.monotonic()<deadline:time.sleep(.1)
                    receipts=list((memory/"receipts").glob("*.json"));assert receipts
                    while json.loads(receipts[0].read_text(encoding="utf-8"))["state"]!="completed" and time.monotonic()<deadline:time.sleep(.1)
                    time.sleep(3.5)
                    while not incoming.empty():
                        e=incoming.get_nowait()
                        if e is not None:events.append(e)
                    assert not any(e.get("type")=="message_end" and e.get("message",{}).get("customType")=="carry-memory-result" for e in events[closed_start:]),events[closed_start:]
                    resume_start=len(events)
                    assert not request("switch_session",sessionPath=original)["cancelled"]
                    result=wait(lambda e:e.get("type")=="message_end" and e.get("message",{}).get("customType") in {"carry-memory-result","carry-memory-error"},resume_start)
                    assert result["message"]["customType"]=="carry-memory-result",result
                    assert "fixture" in json.dumps(result["message"]["content"],ensure_ascii=False),result
                    stored,=memory.glob("projects/*/MEMORY.md")
                    assert stored.read_text(encoding="utf-8")=="站会时间为九点。\n"
                    receipts=list((memory/"receipts").glob("*.json"))
                    assert len(receipts)==1
                    receipt=json.loads(receipts[0].read_text(encoding="utf-8"))
                    assert receipt["state"]=="completed"
                    assert json.loads(receipt["nativeSourceKey"])[0]=="pi"
                    # The same result is persisted in the session and polling
                    # does not create another visible message.
                    time.sleep(3.5)
                    while not incoming.empty():
                        e=incoming.get_nowait()
                        if e is not None:events.append(e)
                    assert sum(e.get("type")=="message_end" and e.get("message",{}).get("customType")=="carry-memory-result" for e in events[start:])==1
                    note_start=len(events)
                    request("prompt",message="已核实测试经验。")
                    result=wait(lambda e:e.get("type")=="message_end" and e.get("message",{}).get("customType") in {"carry-memory-result","carry-memory-error"},note_start)
                    assert result["message"]["customType"]=="carry-memory-result",result
                    rows=[json.loads(p.read_text(encoding="utf-8")) for p in (memory/"receipts").glob("*.json")]
                    assert len(rows)==2 and any(r["kind"]=="note" and r["state"]=="completed" for r in rows)
                    print("Pi real RPC: explicit and note, external queue, receipt while closed, reopen displays exactly once")
                except Exception:
                    stderr.seek(0);print(stderr.read())
                    for e in events[-10:]:print(json.dumps(e,ensure_ascii=False)[:1200])
                    raise
        finally:
            if pi:
                pi.stdin.close()
                try:pi.wait(5)
                except subprocess.TimeoutExpired:pi.terminate();pi.wait(5)
            svc.stdin.close()
            try:svc.wait(5)
            except subprocess.TimeoutExpired:svc.terminate();svc.wait(5)
            output=svc.stdout.read()
            errors=svc.stderr.read()
            print(output.strip())
            if errors:print(errors)
        assert svc.returncode==0 and "RUNS=2" in output,(svc.returncode,output,errors)

if __name__=="__main__":main()
