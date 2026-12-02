import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {EventEmitter} from 'node:events';
import {writeConfig,readConfig} from '../sync/config.js';
import {sendHeartbeat,notifyStopped,readHealth,CLIENT_VERSION} from '../sync/health.js';
import {startWatch,startCheck} from '../sync/watch.js';
import {installAgent,windowsScript,plist,stableNode,repairNodePaths,launchdStart} from '../sync/agent.js';

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(test) { const end=Date.now()+3000;while(!test()){if(Date.now()>end)throw new Error('condition timed out');await sleep(5);} }
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'rank-health-')),dir=join(root,'rank');
  const config={token:'a'.repeat(32),server:'https://rank.test',device_id:'device-1',db_path:join(root,'source.db')};
  writeConfig(config,dir);t.after(()=>rmSync(root,{recursive:true,force:true}));return {root,dir,config};
}

test('心跳只发送状态白名单，单独保存，不覆盖并发同步检查点',async t=>{
  const f=fixture(t);let payload;
  const ok=await sendHeartbeat({dir:f.dir,status:{state:'idle',checked_at:Date.now(),raw_error:'/private/secret',token:'secret'},
    fetcher:async(url,options)=>{
      assert.equal(url,'https://rank.test/agent/heartbeat');payload=JSON.parse(options.body);
      assert.equal(options.headers.authorization,'Bearer '+f.config.token);
      writeConfig({...f.config,synced_days:{today:'hash'}},f.dir);
      return Response.json({ok:true,accepted:true,server_time:123});
    }});
  assert.equal(ok,true);assert.equal(payload.client_version,CLIENT_VERSION);
  assert.equal(JSON.stringify(payload).includes('secret'),false);assert.equal(JSON.stringify(payload).includes(f.root),false);
  assert.deepEqual(readConfig(f.dir).synced_days,{today:'hash'});assert.equal(readHealth(f.dir).state,'idle');
  writeConfig({...f.config,token:'b'.repeat(32)},f.dir);assert.equal(readHealth(f.dir),null);
  assert.equal(await sendHeartbeat({dir:f.dir,config:f.config,status:{state:'idle'},fetcher:()=>assert.fail('stale credential')}),false);
});

test('离线模式不发心跳；断开先在本机生效，关闭通知失败也不能恢复上传',async t=>{
  const f=fixture(t);const previous=process.env.TOKENRANK_OFFLINE;
  process.env.TOKENRANK_OFFLINE='1';
  try {assert.equal(await sendHeartbeat({dir:f.dir,status:{state:'idle'},fetcher:()=>assert.fail('offline network')}),false);}
  finally {if(previous===undefined)delete process.env.TOKENRANK_OFFLINE;else process.env.TOKENRANK_OFFLINE=previous;}
  writeConfig({...f.config,token:null},f.dir);let payload;
  assert.equal(await notifyStopped('USER_DISABLED',{dir:f.dir,config:f.config,fetcher:async(_,o)=>{payload=JSON.parse(o.body);throw new Error('offline');}}),false);
  assert.equal(payload.state,'stopped');assert.equal(payload.error_code,'USER_DISABLED');assert.equal(readConfig(f.dir).token,null);
  assert.equal(await sendHeartbeat({dir:f.dir,status:{state:'idle'},fetcher:()=>assert.fail('disabled network')}),false);
});

test('任务阻塞时心跳持续，检查不重叠；失败后下一周期重新检查',async t=>{
  const f=fixture(t),beats=[];let calls=0,resolve;
  const watcher=startWatch({dir:f.dir,intervalMs:20,heartbeat:async({status})=>{beats.push(status);return true;},
    check:()=>{calls++;return {done:new Promise(r=>resolve=r),cancel:()=>resolve({result:{skipped:'cancelled'}})};}});
  t.after(()=>watcher.stop());await until(()=>beats.length>=4);
  assert.equal(calls,1);assert.ok(beats.every(b=>b.state==='checking'));
  resolve({type:'failure',error_code:'CHECK_TIMEOUT'});await until(()=>beats.some(b=>b.error_code==='CHECK_TIMEOUT'));
  await until(()=>calls===2);assert.equal(calls,2);
  resolve({type:'result',result:{accepted:0},source_day:null});await until(()=>beats.some(b=>b.state==='idle'));
  await watcher.stop();const count=beats.length;await sleep(50);assert.equal(beats.length,count);
});

test('结果不变时按保活周期发心跳，状态变化立即发，服务端可调周期',async t=>{
  const f=fixture(t),beats=[];let clock=1_000_000,ack={},result={accepted:0};
  const watcher=startWatch({dir:f.dir,intervalMs:300_000,now:()=>clock,
    heartbeat:async({status,onAck})=>{beats.push(status.state);onAck(ack);return true;},
    check:()=>({done:Promise.resolve({type:'result',result,source_day:'2026-11-18'}),cancel(){}})});
  t.after(()=>watcher.stop());await watcher.first;
  assert.deepEqual(beats,['checking','idle']);
  clock+=300_000;await watcher.tick();assert.equal(beats.length,2);
  clock+=299_000;await watcher.tick();assert.deepEqual(beats.slice(2),['idle']);
  // Timers fire a few ms late; that must not turn the 10-minute keep-alive into one heartbeat per cycle.
  clock+=300_004;await watcher.beat();assert.equal(beats.length,3);
  clock+=300_004;await watcher.beat();assert.equal(beats.length,4);
  result={accepted:1};clock+=1000;await watcher.tick();assert.deepEqual(beats.slice(4),['uploaded']);
  ack={heartbeat_ms:1_200_000};result={accepted:0};clock+=300_000;await watcher.tick();assert.equal(beats.length,6);
  clock+=900_000;await watcher.beat();assert.equal(beats.length,6);
  clock+=300_000;await watcher.beat();assert.equal(beats.length,7);
});

test('检查进行中的进度不触发额外心跳，也不把数据日期清空',async t=>{
  const f=fixture(t),beats=[];let clock=1_000_000,resolve,progress;
  const watcher=startWatch({dir:f.dir,intervalMs:300_000,now:()=>clock,heartbeat:async({status})=>{beats.push(status);return true;},
    check:({onProgress})=>{progress=onProgress;return {done:new Promise(r=>resolve=r),cancel(){resolve({result:{skipped:'cancelled'}});}};}});
  t.after(()=>watcher.stop());
  await until(()=>resolve);progress({stage:'upload',source_day:'2026-11-18'});resolve({type:'result',result:{accepted:1},source_day:'2026-11-18'});await watcher.first;
  assert.equal(beats.length,2);
  clock+=300_000;resolve=null;const next=watcher.tick();await until(()=>resolve);
  progress({stage:'source',source_day:null});await watcher.beat();assert.equal(beats.length,2);
  assert.equal(watcher.getStatus().source_day,'2026-11-18');
  resolve({type:'result',result:{accepted:1},source_day:'2026-11-18'});await next;assert.equal(beats.length,2);
});

test('检查超过慢检查阈值才上报检查中',async t=>{
  const f=fixture(t),beats=[];let resolve;
  const watcher=startWatch({dir:f.dir,intervalMs:300_000,slowMs:20,heartbeat:async({status})=>{beats.push(status.state);return true;},
    check:()=>({done:new Promise(r=>resolve=r),cancel(){resolve({result:{skipped:'cancelled'}});}})});
  t.after(()=>watcher.stop());
  await until(()=>resolve);resolve({type:'result',result:{accepted:0}});await watcher.first;
  assert.deepEqual(beats,['checking','idle']);
  resolve=null;const second=watcher.tick();await until(()=>resolve);resolve({type:'result',result:{accepted:0}});await second;
  assert.deepEqual(beats,['checking','idle']);
  resolve=null;const third=watcher.tick();await until(()=>beats.length===3);assert.equal(beats[2],'checking');
  resolve({type:'result',result:{accepted:0}});await third;assert.deepEqual(beats.slice(3),['idle']);
});

test('超时只终止自己启动的检查子进程，并将超时与异常退出分开',async()=>{
  const child=new EventEmitter();let killed=[];
  child.send=()=>{};child.kill=signal=>{killed.push(signal);queueMicrotask(()=>child.emit('exit',null,signal));};
  const run=startCheck({timeoutMs:20,spawn:(_file,args,options)=>{assert.deepEqual(args,[]);assert.deepEqual(options.stdio,['ignore','ignore','ignore','ipc']);return child;}});
  assert.deepEqual(await run.done,{type:'failure',error_code:'CHECK_TIMEOUT'});assert.deepEqual(killed,['SIGTERM']);
  const failed=new EventEmitter();failed.send=()=>queueMicrotask(()=>failed.emit('exit',1));failed.kill=()=>assert.fail('already exited');
  assert.deepEqual(await startCheck({spawn:()=>failed}).done,{type:'failure',error_code:'PROCESS_EXIT'});
});

test('真实子进程只读同步：首次上传、无新增心跳、读取失败均可观测',async t=>{
  const f=fixture(t),beats=[],reports=[];
  const db=new DatabaseSync(f.config.db_path);
  db.exec('CREATE TABLE events(ts INTEGER,tool TEXT,model TEXT,input_tokens INTEGER,output_tokens INTEGER,cached_input INTEGER,cache_write INTEGER,total_tokens INTEGER);');
  db.prepare("INSERT INTO events VALUES(?,'codex','test',10,20,30,40,100)").run(Date.now()-1000);db.close();
  const before=readFileSync(f.config.db_path);
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks).toString());
    res.setHeader('content-type','application/json');
    if(req.url==='/report'){reports.push(body);res.end(JSON.stringify({ok:true,accepted:body.days.length}));}
    else {assert.equal(req.url,'/agent/heartbeat');beats.push(body);res.end(JSON.stringify({ok:true,accepted:true,server_time:Date.now()}));}
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();server.close();});
  writeConfig({...f.config,server:'http://127.0.0.1:'+server.address().port},f.dir);
  const watcher=startWatch({dir:f.dir,intervalMs:60000});t.after(()=>watcher.stop());await watcher.first;
  assert.equal(reports.length,1);assert.equal(beats.at(-1).state,'uploaded');assert.equal(beats.at(-1).source_day.length,10);
  await watcher.tick();assert.equal(reports.length,1);assert.equal(beats.at(-1).state,'idle');
  assert.deepEqual(readFileSync(f.config.db_path),before);assert.equal(Object.keys(readConfig(f.dir).synced_days).length,1);
  rmSync(f.config.db_path);await watcher.tick();assert.equal(beats.at(-1).state,'error');assert.equal(beats.at(-1).error_code,'SOURCE_READ_FAILED');
  assert.equal(JSON.stringify(beats).includes(f.root),false);
  await watcher.stop();
});

test('系统托管同步器：重启设置仅属于本项目，Windows 保留子进程退出码',t=>{
  const f=fixture(t),commands=[];const home=join(f.root,'home');mkdirSync(home);
  installAgent({platform:'win32',home,dir:f.dir,runner:(_,args)=>commands.push(args.at(-1)),log(){}});
  const script=commands[0];assert.match(script,/-MultipleInstances IgnoreNew/);assert.match(script,/-AllowStartIfOnBatteries/);
  assert.match(script,/-DontStopIfGoingOnBatteries/);assert.match(script,/-RepetitionInterval/);assert.doesNotMatch(script,/-WakeToRun/);
  assert.match(windowsScript(),/WScript.Quit result/);assert.match(plist(),/<key>KeepAlive<\/key><true\/>/);
  installAgent({platform:'linux',home,dir:f.dir,runner(){},log(){}});
  const unit=readFileSync(join(home,'.config/systemd/user/tokenrank-sync.service'),'utf8');
  assert.match(unit,/Restart=always/);assert.match(unit,/RestartSec=15/);
});

test('子进程已退出时发送失败不再让同步器崩溃',async()=>{
  const child=new EventEmitter();
  child.kill=()=>{};
  child.send=(_msg,callback)=>{const err=Object.assign(new Error('write EPIPE'),{code:'EPIPE'});
    queueMicrotask(()=>{child.emit('error',err);child.emit('error',err);callback(err);child.emit('exit',1);});};
  assert.deepEqual(await startCheck({spawn:()=>child}).done,{type:'failure',error_code:'PROCESS_EXIT'});
});

test('Homebrew 版本目录改用稳定链接；升级删掉旧 Node 后修复服务配置',t=>{
  const root=mkdtempSync(join(tmpdir(),'tokenrank-node-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cellar=join(root,'Cellar/node/26.13.1/bin');mkdirSync(cellar,{recursive:true});writeFileSync(join(cellar,'node'),'');
  mkdirSync(join(root,'opt'),{recursive:true});symlinkSync(join(root,'Cellar/node/26.13.1'),join(root,'opt/node'));
  const node=join(cellar,'node'),stable=join(root,'opt/node/bin/node');
  assert.equal(stableNode(node),stable);
  assert.equal(stableNode('/usr/local/bin/node'),'/usr/local/bin/node');
  assert.equal(stableNode(join(root,'Cellar/node@22/22.13.0/bin/node')),join(root,'Cellar/node@22/22.13.0/bin/node'));
  const home=join(root,'home'),agents=join(home,'Library/LaunchAgents');mkdirSync(agents,{recursive:true});
  const gone=join(root,'Cellar/node/26.0.0/bin/node'),entry='/opt/homebrew/lib/node_modules/token-watcher/bin/tokenwatcher.js';
  const service=label=>`<plist><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${gone}</string><string>${entry}</string><string>serve</string></array></dict></plist>`;
  writeFileSync(join(agents,'com.tokenwatcher.server.plist'),service('com.tokenwatcher.server'));
  writeFileSync(join(agents,'com.tokenrank.sync.plist'),service('com.tokenrank.sync').replace(gone,node));
  const calls=[],logs=[];
  assert.deepEqual(repairNodePaths({home,node:stable,runner:(cmd,args)=>calls.push([cmd,...args]),log:m=>logs.push(m)}),['com.tokenwatcher.server']);
  const fixed=readFileSync(join(agents,'com.tokenwatcher.server.plist'),'utf8');
  assert.ok(fixed.includes(`<string>${stable}</string><string>${entry}</string><string>serve</string>`));assert.ok(!fixed.includes(gone));
  assert.equal(readFileSync(join(agents,'com.tokenrank.sync.plist'),'utf8'),service('com.tokenrank.sync').replace(gone,node));
  assert.deepEqual(calls.map(c=>c.slice(0,2)),[['launchctl','bootout'],['launchctl','bootstrap'],['launchctl','kickstart']]);assert.match(logs[0],/Homebrew/);
  assert.deepEqual(repairNodePaths({home,node:stable,runner:()=>assert.fail('nothing left to repair'),log(){}}),[]);
});

test('launchd 刚卸载时重新载入会失败：重试到成功再启动；已载入直接启动；一直失败如实报错',()=>{
  const uid=process.getuid(),file='/x/Library/LaunchAgents/com.tokenrank.sync.plist';
  let calls=[],fails=2;
  const flaky=(cmd,args)=>{calls.push(args[0]);if(args[0]==='bootstrap'&&fails-->0)throw new Error('Bootstrap failed: 5: Input/output error');
    if(args[0]==='print')throw new Error('Could not find service');return '';};
  launchdStart(flaky,file,{wait:()=>{}});
  assert.deepEqual(calls,['bootstrap','print','bootstrap','print','bootstrap','kickstart']);
  calls=[];launchdStart((cmd,args)=>{calls.push(args[0]);if(args[0]==='bootstrap')throw new Error('Bad request.');return '';},file,{wait:()=>{}});
  assert.deepEqual(calls,['bootstrap','print','kickstart']);
  assert.throws(()=>launchdStart((cmd,args)=>{throw new Error(args[0]==='bootstrap'?'Bootstrap failed: 5':'Could not find service');},file,{attempts:3,wait:()=>{}}),/Bootstrap failed/);
  const ok=[];launchdStart((cmd,args)=>{ok.push(args.join(' '));return '';},file);
  assert.deepEqual(ok,[`bootstrap gui/${uid} ${file}`,`kickstart gui/${uid}/com.tokenrank.sync`]);
});
