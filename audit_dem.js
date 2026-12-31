// ソナ予報 v3.4  node audit_dem.js [--offline | --name=山名]
// 0=合格、1=150m超あり、2=取得不能・入力不備（未完了）。照合対象は標高差のみ。
"use strict";
const fs=require("node:fs"), assert=require("node:assert/strict");
const html=fs.readFileSync(__dirname+"/index.html","utf8");
const db=JSON.parse(html.match(/const MEIZAN = (\[\[.*?\]\]);/s)[1]);
const block=html.match(/const PRESETS = \[([\s\S]*?)\];/)[1];
const presets=[...block.matchAll(/label:"([^"]+)",\s*lat:([-\d.]+),\s*lng:([-\d.]+),\s*elev:(\d+)/g)]
  .map(m=>[m[1].split(" (")[0],+m[2],+m[3],null,[],+m[4]]);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function parseElev(x){
  if(typeof x==="string"&&/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(x.trim()))x=Number(x);
  return Number.isFinite(x)&&x>=-500&&x<=9000?x:null;
}
function verdict(value,registered){
  const delta=Math.abs(value-registered);
  return delta>150?"⚠":delta>100?"△":"✓";
}
function checkInputs(){
  assert.equal(db.length,331,"MEIZAN件数または読み取り方法を確認");
  assert.equal(presets.length,18,"PRESETS件数または読み取り方法を確認");
  assert.equal(presets.length+1,(block.match(/label\s*:/g)||[]).length);
  assert.equal(verdict(2067,1917),"△");
  assert.equal(verdict(2067.4,1917),"⚠");
  assert.equal(verdict(1766.9,1917),"⚠");
  for(const x of ["-----","1917m?","",null,-9999,Infinity,[]])assert.equal(parseElev(x),null);
  assert.equal(parseElev("0"),0);
  for(const [name,lat,lon,,,e] of [...db,...presets]){
    assert.ok(name&&Number.isFinite(lat)&&Math.abs(lat)<=90&&Number.isFinite(lon)&&Math.abs(lon)<=180&&parseElev(e)===e&&e!=null,"不正な登録値 "+name);
  }
  for(const [label,lat,lon,,,e] of presets){
    const name=label.replace(/（[^）]*）/g,"");
    const matches=db.filter(m=>[m[0],...m[4]].includes(name)).map(m=>({
      metres:Math.hypot((m[1]-lat)*111000,(m[2]-lon)*111000*Math.cos(lat*Math.PI/180)),elev:m[5]
    })).sort((a,b)=>a.metres-b.metres);
    const near=matches[0];
    assert.ok(near&&near.metres<=50&&e===near.elev,"DBと比較が必要 "+label);
  }
  console.log("登録値と境界試験 OK",db.length,"座＋",presets.length,"プリセット");
}
async function dem(lat,lon){
  const url=`https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php?lon=${lon}&lat=${lat}&outtype=JSON`;
  for(let tries=0;tries<3;tries++){
    if(tries)await sleep(1000*2**tries);
    try{
      const r=await fetch(url,{signal:AbortSignal.timeout(8000)});
      if(r.status===429)throw new RangeError("GSIの利用制限。監査を中断");
      if(!r.ok)continue;
      const j=await r.json(),e=parseElev(j.elevation);
      return e===null?null:{e,hsrc:j.hsrc??""};
    }catch(err){if(err instanceof RangeError)throw err;}
  }
  return null;
}
async function main(){
  checkInputs();
  if(process.argv.includes("--offline")){console.log("オフライン検査。GSI再取得なし");return;}
  const cache=new Map();
  const target=process.argv.find(x=>x.startsWith("--name="))?.slice(7);
  if(process.argv.slice(2).length&&!target)throw Error("山名を指定するか --offline を使用");
  let missing=0,warn=0,border=0,done=0;
  for(const [name,lat,lon,,,reg] of [...db,...presets]){
    if(target&&name!==target)continue;
    const key=[lat,lon].join(",");
    if(!cache.has(key)){await sleep(300);cache.set(key,await dem(lat,lon));}
    const d=cache.get(key);
    done++;
    if(!d){missing++;console.error("未取得",name,key);continue;}
    const mark=verdict(d.e,reg);
    if(mark==="⚠")warn++;
    if(mark==="△")border++;
    if(mark!=="✓"||target||done>db.length)console.log(mark,name,key,"登録",reg,"DEM",d.e,d.hsrc,"差",Number(Math.abs(d.e-reg).toFixed(3)));
    if(done%50===0)console.error("照合済み",done);
  }
  assert.ok(done>0,"対象なし");
  console.log({done,unique:cache.size,missing,warn,border});
  process.exitCode=missing?2:warn?1:0;
}
main().catch(err=>{console.error(err.message);process.exitCode=2;});
