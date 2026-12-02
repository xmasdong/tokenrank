import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import {requestFixture} from './helpers/request-fixture.mjs';
const flush=()=>new Promise(resolve=>setImmediate(resolve));
for(const path of ['/api/my/overview','/api/my/groups-overview','/api/groups/g1/page']){
 test(`${path} 的统计不等待无关的资料查询；权限和响应内容保持有效`,async t=>{
  const f=requestFixture(t,worker),raw=f.env.DB.prepare.bind(f.env.DB),started=[];let release;
  const gate=new Promise(resolve=>release=resolve);
  f.env.DB.prepare=sql=>{
   const statement=raw(sql);
   for(const method of ['first','all','run']){const original=statement[method].bind(statement);statement[method]=async()=>{
    started.push(sql);if(sql.includes('c.user_id AS connected_user_id'))await gate;return original();
   };}
   return statement;
  };
  const pending=f.req(path);await flush();
  const overlapped=started.some(sql=>/FROM (?:public_usage|ranked_usage)/.test(sql));
  release();const response=await pending;
  assert.equal(overlapped,true);assert.equal(response.status,200);assert.equal(response.data.user.user_id,1);
  if(path.includes('/groups/g1'))assert.ok(response.data.insights && response.data.board);
 });
}
test('接口响应提供服务端耗时，认证失败仍保留原状态及错误正文',async t=>{
 const f=requestFixture(t,worker);
 for(const path of ['/healthz','/api/my/overview','/not-found']){
  const r=await worker.fetch(new Request('https://rank.test'+path),f.env);
  assert.match(r.headers.get('Server-Timing'),/^app;dur=\d+(?:\.\d+)?$/);
  assert.equal(r.status,path==='/healthz'?200:path==='/not-found'?404:401);
 }
});

// D1's primary is in ENAM while mini program requests reach Cloudflare in Europe, so every query that waits on
// another is a transatlantic round trip. Session lookup plus one parallel round; group views also check membership.
test('主要接口只等两轮 D1 往返（群视图因须先核对成员为三轮），响应不变',async t=>{
 const {withLatency}=await import('./helpers/latency.mjs');
 const f=requestFixture(t,worker),plain=requestFixture(t,worker);
 const limits={'/api/me':2,'/api/my/rankings?period=day':2,'/api/my/groups-overview':2,'/api/my/usage?period=week':2,'/api/my/overview':2,
  '/api/leaderboard?scope=public&period=day':2,'/api/leaderboard?scope=group&id=g1&period=day':3,'/api/groups/g1/page':3,'/api/my/achievements':2};
 for(const path of Object.keys(limits))await f.req(path); // Warm up: first calls pay one-off module costs.
 withLatency(f.env,80);
 for(const [path,hops] of Object.entries(limits)){
  const started=performance.now(),slow=await f.req(path),rounds=Math.round((performance.now()-started)/80);
  assert.ok(rounds<=hops,`${path}: ${rounds} 轮 > ${hops}`);
  const fast=await plain.req(path);assert.equal(slow.status,200,path);assert.deepEqual(slow.data,fast.data,path);
 }
});

test('迁移只读：读照常、写返回可重试的 503 且不落库、定时提醒不跑',async t=>{
 const f=requestFixture(t,worker);f.env.READ_ONLY='1';
 assert.equal((await f.req('/api/my/overview')).status,200);
 const before=f.db.prepare('SELECT COUNT(*) n FROM user_subscriptions').get().n;
 const r=await worker.fetch(new Request('https://rank.test/api/subscriptions',{method:'POST',headers:{authorization:'Bearer session-1','content-type':'application/json'},body:'{}'}),f.env);
 assert.equal(r.status,503);assert.equal(r.headers.get('retry-after'),'120');assert.equal((await r.json()).code,'READ_ONLY');
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM user_subscriptions').get().n,before);
 let ran=false;await worker.scheduled({},f.env,{waitUntil:()=>{ran=true;}});assert.equal(ran,false);
 delete f.env.READ_ONLY;await worker.scheduled({},f.env,{waitUntil:p=>{ran=true;p.catch(()=>{});}});assert.equal(ran,true);
});
