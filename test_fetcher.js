// ソナ予報フェッチャー jsdom回帰テスト（モックAPI内蔵）
// 実行: node test_fetcher.js
"use strict";
const fs = require("fs");
const { JSDOM } = require("jsdom");

const html = fs.readFileSync("./index.html", "utf-8");
let pass = 0, fail = 0;
const T = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}  ${detail}`); }
};

// ---- モックデータ生成（5モデル・24時間×日数） ----
const MODEL_IDS = ["ecmwf_ifs025","gfs_seamless","jma_gsm","jma_msm","icon_seamless"];
const VARS = "temperature_2m,apparent_temperature,cloud_cover_low,cloud_cover_mid,cloud_cover_high,wind_gusts_10m,wind_speed_925hPa,wind_direction_925hPa,wind_speed_850hPa,wind_direction_850hPa,wind_speed_800hPa,wind_direction_800hPa,wind_speed_700hPa,wind_direction_700hPa,relative_humidity_1000hPa,relative_humidity_925hPa,relative_humidity_800hPa,relative_humidity_700hPa,relative_humidity_850hPa,pressure_msl,cape,weather_code,precipitation,rain,snowfall,freezing_level_height,convective_inhibition".split(",");
const DATE = "2026-07-04";

function mockForecast(elev) {
  const times = [];
  for (let h = 0; h < 24; h++) times.push(`${DATE}T${String(h).padStart(2,"0")}:00`);
  const hourly = { time: times };
  MODEL_IDS.forEach((mid, mi) => {
    VARS.forEach(v => {
      const arr = times.map((_, h) => {
        // 800hPaはECMWF(0)とGSM(2)が欠測
        if ((v.includes("800hPa")) && (mi === 0 || mi === 2)) return null;
        // CAPEはGFS(1)/ECMWF(0)/ICON(4)のみ
        if (v === "cape" && !(mi === 0 || mi === 1 || mi === 4)) return null;
        // CINはGFSのみ
        if (v === "convective_inhibition") return mi === 1 ? -80 : null;
        // 0℃高度はGFSのみ
        if (v === "freezing_level_height") return mi === 1 ? 4200 : null;
        switch (v) {
          case "temperature_2m": return 10 + h * 0.3 + mi;
          case "apparent_temperature": return 6 + h * 0.3 + mi;
          case "cloud_cover_low": return 15;           // 低雲少（Type B検証用）
          case "cloud_cover_mid": return 10;
          case "cloud_cover_high": return 5;
          case "wind_gusts_10m": return 8 + mi;
          case "pressure_msl": return 1012 - h * 0.05; // 横ばい
          case "cape": return h >= 11 && h < 15 ? 300 : 50;
          case "weather_code":
            // 13時：GFSとICONの2モデルが雷95（同時刻2モデル→⛈️成立の検証）
            if (h === 13 && (mi === 1 || mi === 4)) return 95;
            return h < 12 ? 0 : 1;                     // 快晴/晴れベース
          case "precipitation": return h === 13 ? 0.3 : 0;
          case "rain": return h === 13 ? 0.3 : 0;
          case "snowfall": return 0;
          default:
            if (v.startsWith("relative_humidity_800")) return 86; // 山頂面湿り＝Type B
            if (v.startsWith("relative_humidity_850")) return 90; // 中腹湿り
            if (v.startsWith("relative_humidity")) return 55;
            if (v.startsWith("wind_direction")) return 270 + mi * 4; // ほぼ西で揃う
            if (v.startsWith("wind_speed")) return 6 + mi;
            return 0;
        }
      });
      hourly[`${v}_${mid}`] = arr;
    });
  });
  const daily = { time: [DATE] };
  daily[`sunrise_gfs_seamless`] = [`${DATE}T04:38`];
  daily[`sunset_gfs_seamless`]  = [`${DATE}T19:05`];
  return { latitude: 36.75, longitude: 138.125, elevation: elev, generationtime_ms: 1.2, timezone: "Asia/Tokyo", hourly, daily };
}

// ---- jsdom起動＋fetchモック ----
async function boot() {
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    url: "https://ishicoroservice.github.io/sona-forecast2/",
    beforeParse(window) {
      window.fetch = async (url) => {
        const u = String(url);
        const ok = (obj) => ({ ok: true, status: 200, json: async () => obj });
        if (u.includes("cyberjapandata2.gsi.go.jp"))
          return ok({ elevation: "1917.2", hsrc: "5m（レーザ）" });
        if (u.includes("ensemble-api.open-meteo.com")) {
          // 湿列やMAX併記の主検証には不要なので最小構造（fail-soft経路も同時に検証）
          return ok({ hourly: { time: [] } });
        }
        if (u.includes("air-quality-api.open-meteo.com"))
          return ok({ hourly: { time: [], aerosol_optical_depth: [], dust: [] } });
        if (u.includes("api.open-meteo.com/v1/forecast"))
          {const j=mockForecast(1917),p=new URL(u).searchParams;j.latitude=Number(p.get("latitude"));j.longitude=Number(p.get("longitude"));return ok(j);}
        return { ok: false, status: 404, json: async () => ({}) };
      };
      window.navigator.clipboard = { writeText: async () => {} };
    },
  });
  await new Promise(r => setTimeout(r, 50)); // スクリプト実行待ち
  return dom.window;
}

(async () => {
  console.log("== 起動・グローバル定義 ==");
  const w = await boot();
  T("JST日付境界 UTC15時で翌日",w.forecastDate(new w.Date("2026-07-03T15:00:00Z"))===DATE);
  w.forecastDate=()=>DATE;
  T("スクリプトがReferenceErrorなくロード", typeof w.fetchForecast === "function" && typeof w.pickLevels === "function");
  T("起動時デフォルトが飯縄山", w.document.querySelector("#lat").value.startsWith("36.739"));

  console.log("== pickLevels（気圧面・rhTop切替） ==");
  const pl = w.pickLevels;
  T("1,249m→925主役", pl(1249).main === "925" && pl(1249).rhTop === "925");
  T("1,250m→850主役", pl(1250).main === "850");
  T("1,917m(飯縄)→800主役・rhTop800", pl(1917).main === "800" && pl(1917).rhTop === "800");
  T("2,250m→挟み・rhTop=800", pl(2250).bracket === true && pl(2250).rhTop === "800");
  T("2,449m→挟み・rhTop=800", pl(2449).rhTop === "800");
  T("2,450m→挟み・rhTop=700", pl(2450).bracket === true && pl(2450).rhTop === "700");
  T("2,932m(白馬)→挟み・rhTop=700", pl(2932).bracket === true && pl(2932).rhTop === "700");
  T("3,000m→700主役(非挟み)", pl(3000).main === "700" && pl(3000).bracket === false);
  T("標高不明→暫定700", pl(null).unknown === true && pl(null).main === "700");

  console.log("== 風向ユーティリティ ==");
  T("循環平均 350°&10°→0°付近", Math.abs(w.avgDir([350,10])) < 1e-6 || Math.abs(w.avgDir([350,10]) - 360) < 1e-6);
  T("dirSpreadR 対向2方位→0(割れ)", w.dirSpreadR([0,180]) < 1e-9);
  T("dirSpreadR 同方位→1(一致)", Math.abs(w.dirSpreadR([90,90,90]) - 1) < 1e-9);

  console.log("== codeToRank / rankToCode / precipType ==");
  T("95→8 / 0→0 / 45→4 / 53→5 / 61→6 / 63→7", w.codeToRank(95)===8 && w.codeToRank(0)===0 && w.codeToRank(45)===4 && w.codeToRank(53)===5 && w.codeToRank(61)===6 && w.codeToRank(63)===7);
  T("rank6+雪→71 / rank7+雨→63", w.rankToCode(6,true)===71 && w.rankToCode(7,false)===63);
  T("precipType: 雪0.5cm×雨0.4mm/4h→霙", w.precipType(0.4,0.5,3,4)==="霙");
  T("precipType: 乾き×wc95→雷雨", w.precipType(0,0,95,4)==="雷雨");
  T("precipType: 0.3mm/7h(0.04mm/h)→なし", w.precipType(0.3,0,3,7)==="なし");

  console.log("== seaOfClouds（判例3のしきい値） ==");
  const sc = w.seaOfClouds;
  T("山頂RH86→ガス", sc(15,86,90,"1,900m","1,500m").label.includes("ガス"));
  T("低35×山頂60×中腹75→雲海◎", sc(35,60,75,"3,000m","1,500m").label.includes("◎"));
  T("低25×山頂60×中腹75→◎にならない(低層雲<30)", !sc(25,60,75,"3,000m","1,500m").label.includes("◎"));
  T("低35×山頂60×中腹65→◎にならない(中腹<70)", !sc(35,60,65,"3,000m","1,500m").label.includes("◎"));
  T("低20×山頂50→展望良好", sc(20,50,50,"a","b").label==="低い");

  console.log("== searchMeizan（DB検索） ==");
  const sm = w.searchMeizan;
  T("剱岳→1件", sm("剱岳").length === 1);
  T("剣岳(異体字)→剱岳がヒット(alias・宝剣岳に誤誘導しない)", sm("剣岳").length === 1 && sm("剣岳")[0][0] === "剱岳", `実際:${sm("剣岳").map(x=>x[0]).join(",")}`);
  T("駒ヶ岳→5件（同名）", sm("駒ヶ岳").length === 5);
  T("甲斐駒ヶ岳→別名1件", sm("甲斐駒ヶ岳").length === 1 && sm("甲斐駒ヶ岳")[0][5] === 2967);
  T("北アルプス(山域名)→0件", sm("北アルプス").length === 0);
  T("旭岳→大雪山", sm("旭岳")[0] && sm("旭岳")[0][0] === "大雪山");
  T("正式名『暑寒別岳』で検索→ヒット", sm("暑寒別岳").length === 1 && sm("暑寒別岳")[0][5] === 1492);
  T("正式名『伯母子岳』で検索→ヒット", sm("伯母子岳").length === 1 && sm("伯母子岳")[0][5] === 1344);
  T("正式名『脊振山』で検索→ヒット", sm("脊振山").length === 1);
  T("旧表記『背振山』でも脊振山にヒット(alias)", sm("背振山").length === 1 && sm("背振山")[0][0] === "脊振山");
  T("正式名『涌蓋山』で検索→ヒット", sm("涌蓋山").length === 1);
  T("旧表記『湧蓋山』でも涌蓋山にヒット(alias)", sm("湧蓋山").length === 1 && sm("湧蓋山")[0][0] === "涌蓋山");
  T("『三ッ峠山』(小ッ)で検索→ヒット", sm("三ッ峠山").length === 1 && sm("三ッ峠山")[0][0] === "三ツ峠山");
  T("『三つ峠山』(ひらがな)でもヒット", sm("三つ峠山").length === 1);
  T("促音正規化の副作用なし：ニセイカウシュッペ山", sm("ニセイカウシュッペ山").length === 1);
  T("旧誤字『署寒別岳』『伯母小岳』はDBから消滅", sm("署寒別岳").length === 0 && sm("伯母小岳").length === 0);

  console.log("== プリセット同期（MEIZAN座標との一致） ==");
  const sel = w.document.querySelector("#preset");
  const opts = [...sel.options];
  const pickPreset = (label) => { const i = opts.findIndex(o => o.textContent.includes(label)); sel.value = String(i); w.applyPreset(); };
  const latV = () => w.document.querySelector("#lat").value, lngV = () => w.document.querySelector("#lng").value;
  [["鹿島槍", "鹿島槍ヶ岳"], ["燕岳", "燕岳"], ["常念岳", "常念岳"], ["立山", "立山"]].forEach(([lbl, q]) => {
    pickPreset(lbl);
    const db = sm(q)[0];
    T(`プリセット${lbl}＝DB座標(${db[1]},${db[2]})`, latV() === String(db[1]) && lngV() === String(db[2]), `実際:${latV()},${lngV()}`);
  });
  pickPreset("赤岳");
  const st = w.document.querySelector("#status").textContent;
  T("赤岳プリセット：括弧注釈が外れ『📍 赤岳』表示", st.includes("📍 赤岳") && !st.includes("（八ヶ岳）"), `実際:${st}`);
  pickPreset("飯縄"); // E2Eは従来どおり飯縄山で走らせる（Type Bモック前提を維持）

  console.log("== E2E：fetchForecast→サマリー生成 ==");
  await w.fetchForecast();
  const sum = w.document.querySelector("#summary").textContent;
  T("サマリーが生成される", sum.length > 500);
  T("ヘッダ①取得時刻あり", /取得 \d+\/\d+ \d{2}:\d{2}JST/.test(sum));
  T("ヘッダ②座標照合✓（GSI1917 vs 登録1917）", sum.includes("✓ 標高照合OK"));
  T("ヘッダ③標高ソース＝国土地理院5m", sum.includes("国土地理院5m"));
  T("3時間刻みに湿列（山頂面800hPa）", sum.includes("湿=山頂面800hPa") && /湿\d+/.test(sum));
  T("湿列の値=86（山頂面RH）", /湿86/.test(sum));
  T("Type B：快晴コードでも🌫️霧に補正（RH86≥80）", /早朝.*🌫️ 霧/.test(sum) || /午前.*🌫️ 霧/.test(sum), sum.split("\n").filter(l=>l.includes("早朝")).join(" | "));
  T("午後は雷⛈️（2モデル同時刻95）", /午後\(11-15時\).*⛈️/.test(sum));
  T("800hPa=3モデル表記", sum.includes("800hPa ≒1,900m（3モデル"));
  T("補助850hPa行あり", sum.includes("補助 850hPa"));
  T("雲海行：ガス判定（山頂RH86）", /■ 雲海\(早朝4-9時\): ガス/.test(sum));
  T("CIN行あり（GFS 80）", /CIN 対流の蓋.*: 80/.test(sum));
  T("0℃高度行（GFS 9時・約4200m）", sum.includes("0℃高度(GFS 9時): 約4200m"));
  T("気圧トレンド行あり", sum.includes("■ 気圧トレンド"));
  T("日の出（dailyモデルサフィックスをpickで解決）", sum.includes("日の出 4:38"));
  T("アンサンブル欠測でも本体完走（fail-soft）", sum.includes("アンサンブル=取得なし"));

  console.log("== worstWeatherCode 追加ケース（MAX側ドライ雷保持） ==");
  // 13時単独: MAXモードでは1モデル雷でも⛈️、降水0でも丸めない
  const idx13 = [w.idxAt(DATE, 14)]; // 14時: 全モデル晴れ(1)
  const wcMed = w.withMode("median", () => w.worstWeatherCode(idx13));
  T("14時(全モデル晴れ・RH86)→中央値でも🌫️45(Type B)", wcMed === 45, `実際:${wcMed}`);
  const idxTh = [w.idxAt(DATE, 13)];
  const wcMax = w.withMode("max", () => w.worstWeatherCode(idxTh));
  T("13時MAX→⛈️95", wcMax === 95, `実際:${wcMax}`);
  const wcMed13 = w.withMode("median", () => w.worstWeatherCode(idxTh));
  T("13時中央値→⛈️95（2モデル同時刻）", wcMed13 === 95, `実際:${wcMed13}`);

  console.log("== v3.2-dev1 異常系（2026-11-24） ==");
  const q = id=>w.document.querySelector(id);
  const text = ()=>q("#summary").textContent;
  const originalFetch=w.fetch;
  const ok=obj=>({ok:true,status:200,json:async()=>obj});
  let captured=0;
  w.navigator.clipboard.writeText=async()=>{captured++;};
  const oldTab=q(".day-tab");
  pickPreset("赤岳");
  T("山変更で旧結果破棄・コピー停止",q("#copy").disabled && text()==="");
  try{oldTab.click();}catch(_){}
  await w.copySummary();
  T("古い日付タブ・直接コピーでも旧データ復活なし",captured===0 && text()==="");
  await w.fetchForecast();
  T("新取得で山名が新しい山に固定",text().includes("赤岳（八ヶ岳）") && !text().includes("飯縄山"));
  q("#qname").value="戸隠山"; q("#qname").dispatchEvent(new w.Event("input"));
  await w.fetchForecast();
  T("未確定の検索入力で取得不可",q("#copy").disabled && text()==="");
  pickPreset("飯縄");
  await w.fetchForecast();
  q("#days").value="1";q("#days").dispatchEvent(new w.Event("change"));
  T("日数変更でも結果無効化",q("#copy").disabled && text()==="");
  await w.fetchForecast();
  w.fetch=async()=>({ok:false,status:503,json:async()=>({})});
  await w.fetchForecast();
  T("再取得失敗後に旧結果をコピーできない",q("#copy").disabled && text()==="");
  // 通信中の入力変更: 最初のDEM応答を保留して山変更
  let release;
  w.fetch=async u=>String(u).includes("cyberjapandata2")?await new Promise(r=>{release=r;}):originalFetch(u);
  pickPreset("飯縄"); const pending=w.fetchForecast();
  pickPreset("赤岳"); release(ok({elevation:1917.2,hsrc:"5m"}));await pending;
  T("取得中の入力変更で古い応答を破棄",q("#copy").disabled && text()==="");
  w.fetch=originalFetch;
  pickPreset("飯縄");q("#elev").value="1917";q("#elev").dispatchEvent(new w.Event("input"));
  await w.fetchForecast();
  T("手入力標高は山名を維持するがDEM照合✓なし",text().includes("飯縄山")&&text().includes("手入力")&&!text().includes("✓ 標高照合OK"));
  pickPreset("飯縄");
  const useMock=async edit=>{w.fetch=async u=>{const str=String(u);if(str.includes("api.open-meteo.com/v1/forecast")){const j=mockForecast(1917);edit(j);return ok(j);}return originalFetch(u);};await w.fetchForecast();};
  const alter=(j,v,fn)=>MODEL_IDS.forEach((m,mi)=>{const a=j.hourly[`${v}_${m}`];if(a)j.hourly[`${v}_${m}`]=a.map((x,h)=>fn(x,h,mi));});
  await useMock(j=>{for(const v of ["precipitation","rain","snowfall","relative_humidity_800hPa"])alter(j,v,()=>null);});
  T("全降水欠測は0/降水なしではない",text().includes("降水欠測")&&!text().includes("降水なし")&&/雨—/.test(text()));
  T("山頂RH欠測で展望良好と断定しない",text().includes("山頂RH欠測")&&!text().includes("山頂も乾き・展望良好"));
  await useMock(j=>{alter(j,"precipitation",(_,h)=>h===8?null:0);alter(j,"rain",()=>0);alter(j,"snowfall",()=>0);});
  T("実値0と部分累計を区別",text().includes("3/4h・0–5/5モデル・不足")&&text().includes("実時間降水 0mm"));
  await useMock(j=>{alter(j,"wind_speed_800hPa",(x,h,mi)=>mi===1?0:null);});
  T("1モデルは合意判定不可・0m/sは有効",text().includes("合意判定不可")&&text().includes("有効1/3"));
  await useMock(j=>{alter(j,"weather_code",()=>0);alter(j,"relative_humidity_800hPa",(x,h,mi)=>mi===4?95:mi===1||mi===3?55:null);});
  const band=Array.from({length:4},(_,i)=>w.idxAt(DATE,7+i));
  T("RH中央値55/MAX95で中央値快晴・MAX霧",w.withMode("median",()=>w.worstWeatherCode(band))===0&&w.withMode("max",()=>w.worstWeatherCode(band))===45);
  await useMock(j=>{alter(j,"weather_code",()=>0);alter(j,"relative_humidity_800hPa",(x,h,mi)=>mi===4&&h===8?95:mi===1||mi===3||mi===4?55:null);});
  T("単一湿度ピークではバンド全体を霧にしない",w.withMode("max",()=>w.worstWeatherCode(band))===0&&text().includes("08時95%"));
  await useMock(j=>{alter(j,"weather_code",(x,h,mi)=>h===13&&mi===4?95:0);alter(j,"precipitation",()=>0);alter(j,"rain",()=>0);alter(j,"snowfall",()=>0);alter(j,"relative_humidity_800hPa",x=>x==null?null:55);});
  T("真の単独ドライ雷：MAX95、中央値0",w.withMode("max",()=>w.worstWeatherCode([w.idxAt(DATE,13)]))===95&&w.withMode("median",()=>w.worstWeatherCode([w.idxAt(DATE,13)]))===0);
  await useMock(j=>{j.hourly.time=[];});
  T("HTTP200でも空時刻を拒否",q("#copy").disabled&&text()==="");
  await useMock(j=>{alter(j,"precipitation",(x,h)=>h===8?NaN:h===9?"0":0);});
  T("NaN・文字列0は欠測、数値0は有効",text().includes("2/4h・0–5/5モデル・不足"));
  await useMock(j=>{for(const k of Object.keys(j.hourly))j.hourly[k].splice(8,1);});
  T("時刻自体の欠落を部分集計と明示",text().includes("時刻/日数不足")&&text().includes("3/4h・0–5/5モデル・不足"));
  // ENS: partial positive may count, incomplete negative is unknown; complete negative counts.
  w.fetch=async u=>{const str=String(u);if(str.includes("ensemble-api")){const time=mockForecast(1917).hourly.time;return ok({hourly:{time,precipitation_member01:time.map((_,h)=>h===12?0.2:null),precipitation_member02:time.map((_,h)=>h===12?0:null),precipitation_member03:time.map(()=>0),cape_member01:time.map(()=>0)}});}return originalFetch(u);};
  await w.fetchForecast();
  T("ENS部分欠測：陽性確認・全時刻陰性のみ分母",w.ensPrecipProb(DATE,11,15)===50&&text().includes("50%(有効2/3)"));
  T("ENS全時刻ゼロは0%で有効",w.ensCapeProb(DATE,11,15,1000)===0);
  T("AOD空応答は取得なし",text().includes("遠望AOD=取得なし"));
  // two dates with an explicit missing second-day hour
  q("#days").value="2";q("#days").dispatchEvent(new w.Event("change"));
  await useMock(j=>{const day2="2026-07-05";for(const k of Object.keys(j.hourly)){const a=j.hourly[k];j.hourly[k]=a.concat(k==="time"?a.map(t=>t.replace(DATE,day2)):a);}j.hourly.time.splice(24+8,1);for(const k of Object.keys(j.hourly))if(k!=="time")j.hourly[k].splice(24+8,1);});
  T("複数日を同じ取得レコードで保持",text().includes("2026-07-05")&&q("#days-tabs").children.length===2);
  const saved=text();q("#days-tabs").children[1].click();T("日付切替で山名・全日コピー不変",text()===saved);
  q("#days").value="1";q("#days").dispatchEvent(new w.Event("change"));
  console.log("== v3.2-dev2 由来追跡・詳細表示 ==");
  await useMock(j=>{alter(j,"wind_speed_800hPa",(x,h,mi)=>mi===1?8.41:mi===3?8.49:mi===4?8.48:null);alter(j,"cloud_cover_low",(x,h,mi)=>[10,20,30,40,null][mi]);alter(j,"precipitation",(x,h,mi)=>h===7&&mi===1?1:h===8&&mi===4?2:0);});
  const at12=w.idxAt(DATE,12), wind=w.sourceStats("wind_speed_800hPa",[at12]), cloud=w.sourceStats("cloud_cover_low",[at12]);
  T("未丸めMAX：表示8で同じでも8.49のMSMだけ",wind.max===8.49&&w.sourceLabel(wind.maxRows)==="M");
  T("偶数中央値：20と30の平均25、単一モデル帰属なし",cloud.median===25&&cloud.medianKind==="2値平均"&&w.sourceLabel(cloud.medianRows)==="G+Gs");
  T("構造欠測800面は有効3、モデル順を保持",wind.n===3&&wind.minRows[0].short==="G");
  const rr=w.precipSources([w.idxAt(DATE,7),w.idxAt(DATE,8)]);
  T("降水MAXの時刻ごとの寄与モデルが変わる",rr[0].max===1&&w.sourceLabel(rr[0].maxRows)==="G"&&rr[1].max===2&&w.sourceLabel(rr[1].maxRows)==="I");
  T("標準文に時刻別MAXと時間帯寄与を出力",text().includes("MAX由来:M/")&&text().includes("雨MAX寄与 07-04 07:G")&&text().includes("雨MAX寄与 07-04 08:I"));
  const beforeDetail=text();q("#detail-panel").open=true;w.renderDetail();
  T("詳細は別コピー・標準文を変更しない",text()===beforeDetail&&q("#detail-text").textContent.includes("平均(G+Gs)")&&q("#detail-text").textContent.includes("単一モデル累計MAX 2.00:I"));
  q("#detail-step").value="1";q("#detail-var").value="all";w.renderDetail();
  T("1時間・全変数表示で00/01時と生コード",q("#detail-text").textContent.includes("01時")&&q("#detail-text").textContent.includes("生値のみ（集計は別規則）"));
  const payload=w.detailPayload();T("JSONは取得レコードとモデルIDを保持",payload.request.name.includes("飯縄")&&payload.modelIds.length===5&&payload.byModel.jma_msm.wind_speed_800hPa[at12]===8.49&&payload.modelInitialization===null);
  await useMock(j=>{alter(j,"relative_humidity_800hPa",(x,h,mi)=>mi===0||mi===2?null:95);alter(j,"weather_code",()=>0);});
  const tied=w.sourceStats("relative_humidity_800hPa",[w.idxAt(DATE,12)]), aa={};w.withMode("max",()=>w.worstWeatherCode([w.idxAt(DATE,12)],aa));
  T("同値MAX全モデル追跡",w.sourceLabel(tied.maxRows)==="G+M+I");
  T("天気記号のRH補正理由を記録",aa.reason==="山頂RH補正"&&aa.baseRank===0&&aa.rank===4);
  T("AOD既存境界を維持（以下）",w.aodBand(.2).label==="クリア"&&w.aodBand(.4).label==="良好"&&w.aodBand(.7).label==="やや霞み"&&w.aodBand(.70001).label==="白い");
  await useMock(j=>{for(const v of VARS)alter(j,v,()=>null);});T("全変数全欠測は取得失敗",q("#copy").disabled&&text()==="");
  await useMock(j=>{j.timezone="GMT";});T("JST不一致の応答を拒否",q("#copy").disabled&&text()==="");
  await useMock(j=>{j.hourly.time.reverse();});T("時刻順序異常を拒否",q("#copy").disabled&&text()==="");
  console.log("== v3.2-rc1 API品質・競合 ==");
  await useMock(j=>{alter(j,"relative_humidity_800hPa",(x,h,mi)=>mi===1?101:mi===3?-1:x);alter(j,"wind_speed_800hPa",(x,h,mi)=>mi===1?-10:x);alter(j,"precipitation",(x,h,mi)=>mi===1?-1:x);alter(j,"weather_code",(x,h,mi)=>mi===1?123:x);});
  let dd=w.detailPayload();
  T("RH・風・降水・WMO異常値を欠測化",dd.byModel.gfs_seamless.relative_humidity_800hPa[0]===null&&dd.byModel.jma_msm.relative_humidity_800hPa[0]===null&&dd.byModel.gfs_seamless.wind_speed_800hPa[0]===null&&dd.byModel.gfs_seamless.precipitation[0]===null&&dd.byModel.gfs_seamless.weather_code[0]===null&&dd.quality.length===5&&text().includes("API応答異常"));
  await useMock(j=>{j.hourly_units={wind_speed_800hPa_gfs_seamless:"km/h",wind_speed_800hPa_jma_msm:"m/s"};j.hourly.precipitation_icon_seamless.pop();});
  dd=w.detailPayload();T("単位不一致は変換推測せず欠測、短配列の末尾は欠測",dd.byModel.gfs_seamless.wind_speed_800hPa===null&&dd.byModel.jma_msm.wind_speed_800hPa[0]===9&&dd.byModel.icon_seamless.precipitation[23]===null&&dd.quality.some(x=>x.includes("単位不一致"))&&dd.quality.some(x=>x.includes("配列長")));
  await useMock(j=>{j.hourly.time[0]="2026-02-30T00:00";});T("存在しない暦日を拒否",q("#copy").disabled);
  await useMock(j=>{j.utc_offset_seconds=0;});T("UTCオフセット不一致を拒否",q("#copy").disabled);
  await useMock(j=>{j.latitude=91;});T("格子緯度範囲外を拒否",q("#copy").disabled);
  await useMock(j=>{for(const k of Object.keys(j.hourly)){const a=j.hourly[k];j.hourly[k]=a.concat(k==="time"?a.map(t=>t.replace(DATE,"2026-07-05")):a);}});T("要求1日で2日応答を拒否",q("#copy").disabled);
  q("#days").value="3";q("#days").dispatchEvent(new w.Event("change"));
  await useMock(j=>{for(const k of Object.keys(j.hourly)){const a=j.hourly[k];j.hourly[k]=a.concat(k==="time"?a.map(t=>t.replace(DATE,"2026-07-06")):a);}});
  T("中間日全欠測も日付と欠測警告を維持",q("#days-tabs").children.length===3&&text().includes("2026-07-05")&&text().includes("時刻/日数不足"));
  q("#days").value="1";q("#days").dispatchEvent(new w.Event("change"));
  await useMock(j=>{alter(j,"relative_humidity_800hPa",(x,h,mi)=>mi===1?79.6:mi===3?79.6:mi===4?89.6:null);alter(j,"weather_code",()=>0);});
  T("RH79.6/89.6の表示丸めは80/90判定と区別",text().includes("中央値RH未丸め79.6%")&&text().includes("MAX RH未丸め89.6%")&&text().includes("MAXガス圏80+"));
  await useMock(j=>{alter(j,"weather_code",()=>0);alter(j,"relative_humidity_800hPa",(x,h,mi)=>mi===1||mi===3||mi===4?80:null);});
  T("RH80ちょうどはガス、雷優先維持",w.withMode("median",()=>w.worstWeatherCode([w.idxAt(DATE,12)]))===45);
  T("挟み帯RH面境界2449/2450m",w.pickLevels(2449).rhTop==="800"&&w.pickLevels(2450).rhTop==="700");
  w.fetch=async u=>{const str=String(u),time=mockForecast(1917).hourly.time;if(str.includes("ensemble-api"))return ok({timezone:"GMT",hourly:{time,precipitation_member01:time.map(()=>0)}});if(str.includes("air-quality-api"))return ok({hourly:{time:time.slice().reverse(),aerosol_optical_depth:time.map(()=>0)}});return originalFetch(u);};
  await w.fetchForecast();T("補助API時刻異常は本体を止めず補助のみ取得なし",!q("#copy").disabled&&w.detailPayload().ensemble===null&&w.detailPayload().airQuality===null);
  w.fetch=async u=>{const str=String(u),time=mockForecast(1917).hourly.time;if(str.includes("ensemble-api"))return ok({hourly:{time,precipitation_member01:time.map(()=>-1),precipitation_member02:time.map(()=>0)}});if(str.includes("air-quality-api"))return ok({hourly:{time,aerosol_optical_depth:time.map((_,i)=>i===8?-1:.2),dust:time.map(()=>null)}});return originalFetch(u);};
  await w.fetchForecast();T("ENS負降水を未発生と数えない、AOD部分欠測を明示",w.ensPrecipProb(DATE,7,11)===0&&text().includes("0%(有効1/2)")&&text().includes("AOD0.20)(部分3/4h)"));
  // 非同期検索の旧応答は新しい候補・結果を上書きしない
  const waiting=[];w.fetch=async u=>String(u).includes("nominatim")?await new Promise(r=>waiting.push(r)):ok({results:[]});
  q("#qname").value="存在しない山甲";q("#qname").dispatchEvent(new w.Event("input"));const searchOld=w.geocode();
  pickPreset("飯縄");waiting[0](ok([{name:"旧候補",lat:"35",lon:"137",category:"natural",type:"peak"}]));await searchOld;
  T("検索中のプリセット変更で旧候補を破棄",q("#cand").children.length===0&&q("#lat").value.startsWith("36.739"));
  q("#qname").value="未確認山名";q("#qname").dispatchEvent(new w.Event("input"));q("#lat").value="36.5";q("#lat").dispatchEvent(new w.Event("input"));q("#lng").value="138.5";q("#lng").dispatchEvent(new w.Event("input"));w.fetch=originalFetch;await w.fetchForecast();
  T("未確定の検索名を手入力座標の山名にしない",w.detailPayload().request.name==="指定地点");
  w.fetch=originalFetch;
  console.log("== v3.2-rc2 実API形式 ==");
  pickPreset("飯縄");
  await useMock(j=>{j.hourly_units={wind_speed_800hPa_ecmwf_ifs025:"undefined",wind_speed_800hPa_gfs_seamless:"m/s",wind_speed_800hPa_jma_msm:"m/s",wind_speed_800hPa_icon_seamless:"m/s",relative_humidity_800hPa_ecmwf_ifs025:"undefined",relative_humidity_800hPa_gfs_seamless:"%",relative_humidity_800hPa_jma_msm:"%",relative_humidity_800hPa_icon_seamless:"%"};});
  dd=w.detailPayload();T("undefined＋全nullは未提供、異常なし",dd.quality.length===0&&dd.unavailableSeries.length===2&&text().includes("単位未定義・全欠測 2系列"));
  q("#detail-panel").open=true;w.renderDetail();T("有効モデルの単位表示",q("#detail-text").textContent.includes("wind_speed_800hPa [m/s]")&&q("#detail-text").textContent.includes("relative_humidity_800hPa [%]")&&!q("#detail-text").textContent.includes("[undefined]"));
  await useMock(j=>{j.hourly_units={wind_speed_800hPa_gfs_seamless:"undefined",wind_speed_800hPa_jma_msm:"km/h"};});dd=w.detailPayload();T("undefined＋実値と誤単位＋実値は拒否",dd.quality.length===2&&dd.unavailableSeries.length===0&&dd.byModel.gfs_seamless.wind_speed_800hPa===null&&dd.byModel.jma_msm.wind_speed_800hPa===null);
  T("部分的単位未返却は暫定表示",w.detailUnit("wind_speed_800hPa",w.idxAt(DATE,12)).includes("単位一部未返却"));
  await useMock(j=>{j.hourly_units={wind_speed_800hPa_ecmwf_ifs025:"undefined"};j.hourly.wind_speed_800hPa_ecmwf_ifs025.pop();});dd=w.detailPayload();T("短い全nullは配列長異常を保持",dd.quality.some(x=>x.includes("配列長"))&&dd.unavailableSeries.length===0);
  await useMock(j=>{j.hourly_units={wind_speed_800hPa_ecmwf_ifs025:"undefined"};j.hourly.wind_speed_800hPa_ecmwf_ifs025=null;});dd=w.detailPayload();T("明示null系列の未提供記録",dd.unavailableSeries.length===1&&dd.quality.length===0);
  await useMock(j=>{alter(j,"wind_gusts_10m",(x,h,mi)=>mi===2||mi===3?null:x);});T("突風3モデルは参考期待数と整合",!text().includes("wind_gusts_10m:3–3/5"));
  await useMock(j=>{alter(j,"wind_gusts_10m",(x,h,mi)=>mi===0||mi===2||mi===3?null:x);});T("突風2モデルなら不足警告",text().includes("wind_gusts_10m:2–2/3"));
  await useMock(j=>{alter(j,"precipitation",(x,h)=>h===7?0.1:0);alter(j,"rain",(x,h)=>h===7?0.1:0);alter(j,"snowfall",()=>0);});T("微量の非ゼロ降水を隠さない",text().includes("実時間降水 0.1mm")&&text().includes("微量降水・雨雪判定閾値未満"));
  await useMock(j=>{alter(j,"precipitation",()=>0);alter(j,"rain",()=>0);alter(j,"snowfall",()=>0);});T("真の0降水は降水なし",text().includes("降水なし")&&!text().includes("微量降水"));
  console.log("== v3.2-rc3 座標・長期欠測表示 ==");
  sel.value=String(opts.findIndex(o=>o.textContent.startsWith("槍ヶ岳 (")));w.applyPreset();T("槍ヶ岳プリセットを公式座標に同期",Number(q("#lat").value)===36.3419444&&Number(q("#lng").value)===137.6475);
  pickPreset("飯縄");
  w.fetch=async u=>{const str=String(u),time=mockForecast(1917).hourly.time;if(str.includes("air-quality-api"))return ok({hourly:{time,aerosol_optical_depth:time.map((_,i)=>i<7?.2:null),dust:time.map(()=>0)}});return originalFetch(u);};
  await w.fetchForecast();T("AOD全欠測帯を省略せず表示",text().includes("午前欠測")&&text().includes("午後欠測"));
  T("指定モデル数と実有効数を区別",text().includes("指定5モデル・実有効数は時刻別"));
  sel.value=String(opts.findIndex(o=>o.textContent.startsWith("妙高山 (")));w.applyPreset();T("妙高山プリセットと既存DB座標一致",Number(q("#lat").value)===36.8913888&&Number(q("#lng").value)===138.1136111);
  T("正式版番号v3.4",q("h1 .ver").textContent==="v3.4");

  console.log("== v3.3 監査再現・異常系 ==");
  pickPreset("飯縄");q("#days").value="1";w.fetch=originalFetch;
  await useMock(j=>{j.latitude=0;j.longitude=0;});T("遠隔格子拒否",q("#copy").disabled&&q("#status").textContent.includes("100km超"));
  await useMock(j=>{j.hourly.time=j.hourly.time.map(t=>t.replace(DATE,"2020-01-01"));});T("過去日応答拒否",q("#copy").disabled&&q("#status").textContent.includes("要求JST期間外"));
  await useMock(j=>{j.elevation=3000;});T("要求標高と応答の矛盾拒否",q("#copy").disabled&&q("#status").textContent.includes("標高が不一致"));
  await useMock(j=>{j.elevation=null;});dd=w.detailPayload();T("応答標高欠測時に指定標高を暫定使用",dd.levels.main==="800"&&dd.meta.responseElev===null&&text().includes("気温補正未確認"));
  await useMock(j=>{j.timezone=null;j.utc_offset_seconds=null;});T("JST情報欠測を明示",text().includes("JST情報未返却"));
  await useMock(j=>{j.hourly_units={temperature_2m_ecmwf_ifs025:"°C"};});T("部分単位欠測を標準文とJSONに明示",w.detailPayload().missingUnits.length>0&&text().includes("API単位情報未返却"));
  await useMock(j=>{alter(j,"temperature_2m",(x,h,mi)=>mi===0?500:x);alter(j,"freezing_level_height",()=>-9999);});dd=w.detailPayload();T("非物理温度と番兵値を欠測化",dd.byModel.ecmwf_ifs025.temperature_2m.every(x=>x===null)&&dd.byModel.gfs_seamless.freezing_level_height.every(x=>x===null));
  await useMock(j=>{for(const k of Object.keys(j.hourly))if(k!=="time"&&!k.startsWith("pressure_msl_"))j.hourly[k]=j.hourly.time.map(()=>null);});T("気圧しかない応答拒否",q("#copy").disabled);
  await useMock(j=>{alter(j,"weather_code",()=>0);alter(j,"relative_humidity_800hPa",(x,h,mi)=>h===4&&mi===1?20:null);alter(j,"cloud_cover_low",(x,h,mi)=>h===4&&mi===1?0:null);alter(j,"relative_humidity_850hPa",()=>null);});T("部分欠測の雲海/展望を保留",text().includes("■ 雲海(早朝4-9時): 判定保留")&&!text().includes("山頂も乾き・展望良好"));
  await useMock(j=>{alter(j,"weather_code",()=>66);alter(j,"precipitation",()=>1);alter(j,"rain",()=>1);alter(j,"snowfall",()=>0);});T("着氷性降水を標準文・表で独立保持",text().includes("着氷性降水信号")&&q("#tbl").textContent.includes("着氷")&&q("#band-detail-body").textContent.includes("着氷性降水信号"));
  await useMock(j=>{alter(j,"weather_code",()=>48);});T("着氷霧信号を保持",text().includes("着氷霧信号"));
  await useMock(j=>{alter(j,"weather_code",()=>96);});T("雹の信号を独立保持",text().includes("雹を伴う雷信号")&&q("#tbl").textContent.includes("雹")&&q("#band-detail-body").textContent.includes("雹を伴う雷信号"));
  await useMock(j=>{alter(j,"weather_code",()=>63);alter(j,"precipitation",(x,h,mi)=>mi===0?0:null);});T("モデル部分欠測時は霧雨丸め禁止",w.withMode("max",()=>w.worstWeatherCode([w.idxAt(DATE,7)]))===63&&text().includes("降水モデル/時刻不足"));
  await useMock(j=>{alter(j,"weather_code",()=>71);alter(j,"rain",()=>null);alter(j,"snowfall",()=>1);alter(j,"precipitation",()=>1);});T("雨欠測でも既知の降雪信号を残す",w.withMode("median",()=>w.worstWeatherCode([w.idxAt(DATE,7)]))===71&&text().includes("降雪あり・雨雪種別不確実"));
  await useMock(j=>{alter(j,"weather_code",(x,h,mi)=>mi===0?95:null);alter(j,"precipitation",()=>0);});T("1有効モデル雷を2モデル雷と混同しない",w.withMode("median",()=>w.worstWeatherCode([w.idxAt(DATE,7)]))!==95&&w.withMode("max",()=>w.worstWeatherCode([w.idxAt(DATE,7)]))===95&&text().includes("雷信号"));
  await useMock(j=>{alter(j,"weather_code",()=>63);alter(j,"precipitation",(x,h)=>h===5?.5:0);alter(j,"rain",(x,h)=>h===5?.5:0);alter(j,"snowfall",()=>0);});T("3h表示外の1時間降水ピーク保持",text().includes("降水1h MAX 0.5mm @07-04 05時（直前1h）"));
  T("降水積算時刻の注記",text().includes("午前7–11時は08〜11時の終端値"));
  await useMock(j=>{alter(j,"precipitation",()=>1);alter(j,"rain",()=>0);alter(j,"snowfall",()=>0);alter(j,"weather_code",()=>63);});T("雨雪ゼロでも総降水正なら種別未確定",text().includes("降水・種別未確定"));
  const auxTime=mockForecast(1917).hourly.time;
  const auxGood={latitude:36.75,longitude:138.125,timezone:"Asia/Tokyo",hourly_units:{aerosol_optical_depth:"",dust:"μg/m³"},hourly:{time:auxTime,aerosol_optical_depth:auxTime.map(()=>.1),dust:auxTime.map(()=>100)}};
  w.fetch=async u=>String(u).includes("air-quality-api")?ok({...auxGood,latitude:0,longitude:0}):originalFetch(u);await w.fetchForecast();T("遠隔補助格子を拒否・本体完走",w.detailPayload().airQuality===null&&!q("#copy").disabled);
  w.fetch=async u=>String(u).includes("air-quality-api")?ok({...auxGood,hourly:{...auxGood.hourly,aerosol_optical_depth:auxTime.map(()=>null)}}):originalFetch(u);await w.fetchForecast();T("AOD全欠測でも黄砂独立表示",w.detailPayload().airQuality.dust.every(v=>v===100)&&text().includes("⚠黄砂"));
  w.fetch=async u=>String(u).includes("air-quality-api")?ok(auxGood):originalFetch(u);await w.fetchForecast();T("高RHで遠望クリアを出さない",q("#meta").textContent.includes("雲中・遠望評価不可")&&!q("#meta").textContent.includes("遠望 🔵"));
  w.fetch=async u=>String(u).includes("air-quality-api")?ok({...auxGood,hourly_units:{aerosol_optical_depth:"kg",dust:"μg/m³"}}):originalFetch(u);await w.fetchForecast();T("AOD誤単位拒否・黄砂保持",w.detailPayload().airQuality.aod.every(v=>v===null)&&text().includes("⚠黄砂"));
  w.fetch=async u=>String(u).includes("ensemble-api")?ok({latitude:36.75,longitude:138.125,timezone:"Asia/Tokyo",hourly:{time:auxTime,temperature_2m_member01:auxTime.map(()=>10),wind_speed_850hPa_member01:auxTime.map(()=>20)}}):originalFetch(u);await w.fetchForecast();T("ENS風・気温のみでもばらつき表示",text().includes("ばらつき午前")&&text().includes("風850hPaピーク"));
  w.fetch=async u=>String(u).includes("cyberjapandata2")?ok({elevation:2067.4,hsrc:"5m"}):String(u).includes("/v1/forecast")?ok(mockForecast(2067)):originalFetch(u);await w.fetchForecast();T("DEM差150.4mは未丸めで警告",w.demVerdict().ok===false&&text().includes("150.4m差"));
  T("雄阿寒岳と雌阿寒岳を別地点と扱う",sm("雄阿寒岳").length===0&&sm("雌阿寒岳").length===1);
  T("富士山五合目を山頂DBに部分一致させない",sm("富士山五合目").length===0);
  pickPreset("飯縄");let searchCalls=0;w.fetch=async()=>{searchCalls++;return ok([]);};q("#qname").value="剱岳";q("#qname").dispatchEvent(new w.Event("input"));await w.geocode();const candidate=q("#cand .cand-btn");T("DB確定候補の不要通信削減・明示選択",searchCalls===0&&!!candidate&&q("#copy").disabled);q("#qname").value="飯縄山";q("#qname").dispatchEvent(new w.Event("input"));candidate.click();await w.fetchForecast();T("破棄済み候補クリック無効",q("#copy").disabled&&q("#status").textContent.includes("選択"));
  pickPreset("飯縄");let resume;w.fetch=async u=>String(u).includes("cyberjapandata2")?new Promise(r=>resume=r):originalFetch(u);const stale=w.fetchForecast();q("#lat").value="";q("#lat").dispatchEvent(new w.Event("input"));await w.fetchForecast();resume(ok({elevation:1917.2,hsrc:"5m"}));await stale;T("無効入力との競合でボタン停止しない",!q("#go").disabled&&q("#go").textContent==="予報を取得");
  let aborted=false;w.fetch=async(u,{signal})=>{signal.addEventListener("abort",()=>aborted=true);return {ok:true,json:()=>new Promise(()=>{})};};let timedOut=false;try{await w.fetchT("mock:",20);}catch(_){timedOut=true;}T("HTTPヘッダ後の本文停止もタイムアウト",timedOut&&aborted);
  pickPreset("飯縄");w.fetch=originalFetch;await w.fetchForecast();w.navigator.clipboard.writeText=async()=>{throw Error("blocked")};w.document.execCommand=()=>false;await w.copySummary();T("コピー失敗を成功表示しない",!q("#copy").textContent.includes("✓")&&q("#status").textContent.includes("コピー失敗"));
  T("2/3の風一致は合意保留",w.agreement(0,2,3)[1].includes("合意保留"));
  console.log("== v3.3-dev2 実時間降水・代表ピーク ==");
  T("実時間午前の終端ラベル08〜11",w.intervalLabels(DATE,7,11).join(",")=== [8,9,10,11].map(h=>DATE+"T"+String(h).padStart(2,"0")+":00").join(","));
  T("年末・翌日00時へ正しく接続",w.intervalLabels("2026-12-31",19,24).at(-1)==="2027-01-01T00:00");
  T("うるう日境界",w.intervalLabels("2028-02-28",23,24)[0]==="2028-02-29T00:00");
  await useMock(j=>{alter(j,"precipitation",(x,h)=>h===7?2:h===11?3:0);alter(j,"rain",(x,h)=>h===7?2:h===11?3:0);alter(j,"snowfall",()=>0);});
  const r0=w.realPrecip(DATE,0,7),r1=w.realPrecip(DATE,7,11),rn=w.realPrecip(DATE,19,24);
  T("07時終端は早朝・11時終端は午前",r0.p.median===2&&r1.p.median===3&&r1.peak===3);
  T("最終夜の翌00時欠測をゼロ補完しない",rn.p.n===4&&rn.p.total===5&&!rn.p.complete&&text().includes("4/5h・0–5/5モデル・不足"));
  T("画面・標準文・詳細は実時間降水のみ",q("#tbl").querySelectorAll("td.precip")[1].querySelector(".num").textContent==="3.0"&&q("#band-detail-body").textContent.includes("合計降水量 3mm")&&text().includes("実時間降水 3mm")&&!text().includes("旧ラベル")&&!q("#band-detail-body").textContent.includes("旧ラベル"));
  T("通常表をコンパクトに戻す",!q("#tbl").textContent.includes("旧ラベル")&&!q("#tbl").textContent.includes("5/5モデル")&&!q("#band-detail").open);
  T("詳細に雨雪内訳・ピークを維持",["合計降水量","雨 ","雪 ","1h MAX"].every(x=>q("#band-detail-body").textContent.includes(x)));
  T("最終夜の欠測は表にも短く残す",q("#tbl").querySelectorAll("td.precip")[4].textContent.includes("4/5h"));
  const cp0=text();q("#band-detail").open=true;q("#agg").value="max";q("#agg").dispatchEvent(new w.Event("change"));T("詳細開閉・MAX切替で標準文不変",text()===cp0&&q("#band-detail").open);q("#band-detail").open=false;q("#agg").value="median";q("#agg").dispatchEvent(new w.Event("change"));
  q("#detail-panel").open=true;w.renderDetail();
  T("モデル別累計も07時は早朝、11時は午前",q("#detail-text").textContent.split("\n").some(x=>x.startsWith(" 早朝:")&&x.includes("E=2.00"))&&q("#detail-text").textContent.split("\n").some(x=>x.startsWith(" 午前:")&&x.includes("E=3.00")));
  T("JSONは集計方式を記録し旧集計を出力しない",w.detailPayload().precipitationConvention.actionBand==="end_labels_(start,end]"&&!Object.hasOwn(w.detailPayload().precipitationConvention,"legacyBand")&&w.detailPayload().precipitationConvention.weatherSymbolBand==="point_labels_[start,end)");
  T("標準文・詳細の降水ピークと寄与を終端時刻で統一",text().includes("雨MAX寄与 07-04 07:全")&&text().includes("雨MAX寄与 07-04 11:全")&&q("#band-detail-body").textContent.includes("7/4 10〜11時"));
  T("全帯の終端ラベルは重複なし24時間",new Set([[0,7],[7,11],[11,15],[15,19],[19,24]].flatMap(([a,b])=>w.intervalLabels(DATE,a,b))).size===24);
  T("雄山を大汝山へ同一視しない",sm("雄山").length===0&&sm("大汝山")[0][0]==="立山");
  T("草津白根山を本白根山に同一視しない",sm("草津白根山").length===0&&sm("本白根山").length===1);
  T("代表峰表示",w.representative("立山").includes("大汝山")&&w.representative("丹沢山").includes("蛭ヶ岳")&&w.representative("剱岳")==="");
  T("近接する異名ピークは除外しない",!w.sameCandidate({name:"雄山",latitude:36.57,longitude:137.62},{name:"大汝山",latitude:36.57,longitude:137.62}));
  T("同名でも数km離れた地点は除外しない",!w.sameCandidate({name:"丹沢山",latitude:35.49,longitude:139.14},{name:"丹沢山",latitude:35.47,longitude:139.16}));
  T("同名同位置だけ重複排除",w.sameCandidate({name:"剱岳",latitude:36.62,longitude:137.62},{name:"剱岳",latitude:36.62,longitude:137.62}));
  w.fetch=async u=>String(u).includes("ensemble-api")?ok({latitude:36.75,longitude:138.125,elevation:3000,timezone:"Asia/Tokyo",hourly:{time:auxTime,temperature_2m_member01:auxTime.map(()=>10),precipitation_member01:auxTime.map((_,h)=>h===11?1:0),precipitation_member02:auxTime.map(()=>0)}}):originalFetch(u);await w.fetchForecast();
  T("ENS実時間降水確率は境界を正しく割当",w.ensRealPrecip(DATE,7,11).value===50&&w.ensPrecipProb(DATE,7,11)===50&&text().includes("午前50%"));
  T("ENS最終夜は未到達メンバーを分母から除外",w.ensRealPrecip(DATE,19,24).n===0&&w.ensRealPrecip(DATE,19,24).value===null);
  T("ENS応答標高矛盾は気温だけ拒否",w.detailPayload().ensemble.temp[0].every(v=>v===null)&&w.detailPayload().ensemble.precip[0][11]===1&&text().includes("ENS応答標高不一致"));
  q("#days").value="2";
  await useMock(j=>{for(const k of Object.keys(j.hourly)){const a=j.hourly[k];j.hourly[k]=a.concat(k==="time"?a.map(t=>t.replace(DATE,"2026-07-05")):a);}for(const m of MODEL_IDS){j.hourly["precipitation_"+m][24]=4;j.hourly["rain_"+m][24]=4;j.hourly["precipitation_"+m][23]=0;j.hourly["rain_"+m][23]=0;}});
  T("翌00時の降水を前日23〜24時に割当",w.realPrecip(DATE,19,24).p.median===4&&w.realPrecip(DATE,19,24).p.complete&&w.realPrecip("2026-07-05",0,7).p.median===0);
  T("翌00時ピークを日時・モデル付き表示",w.realPrecipText(DATE,19,24).includes("07-05 00:00:全"));
  q("#days").value="1";
  w.fetch=async u=>String(u).includes("ensemble-api")?ok({latitude:36.75,longitude:138.125,elevation:1917,timezone:"Asia/Tokyo",hourly:{time:auxTime,precipitation_member01:[-5],temperature_2m_member01:auxTime.map(()=>10)}}):String(u).includes("air-quality-api")?ok({...auxGood,hourly:{...auxGood.hourly,dust:[-1]}}):originalFetch(u);await w.fetchForecast();
  T("ENS配列長と異常値を記録",w.detailPayload().ensemble.meta.warnings.some(s=>s.includes("配列長不一致"))&&w.detailPayload().ensemble.meta.warnings.some(s=>s.includes("異常値")));
  T("黄砂配列長と異常値を記録",w.detailPayload().airQuality.meta.warnings.some(s=>s.includes("配列長/形式不一致"))&&w.detailPayload().airQuality.meta.warnings.some(s=>s.includes("異常値")));
  q("#qname").value="旭岳";q("#qname").dispatchEvent(new w.Event("input"));let aliasCalls=0;w.fetch=async u=>{aliasCalls++;return String(u).includes("msearch.gsi")?ok([{geometry:{coordinates:[137.74583,36.75778]},properties:{title:"旭岳"}}]):ok([]);};await w.geocode();T("同名別峰を含む別名検索は外部候補も提示",aliasCalls===3&&q("#cand").textContent.includes("大雪山")&&q("#cand .cand-btn:nth-of-type(2)")!=null);
  pickPreset("飯縄");
  const eu={latitude:36.75,longitude:138.125,elevation:1917,timezone:"Asia/Tokyo",hourly_units:{cloud_cover_low_member01:"undefined",cloud_cover_low_member02:"undefined",cloud_cover_low_member03:"undefined",cloud_cover_low_member04:"%",precipitation_member01:"mm"},hourly:{time:auxTime,cloud_cover_low_member01:auxTime.map(()=>null),cloud_cover_low_member02:auxTime.map(()=>10),cloud_cover_low_member03:[null],cloud_cover_low_member04:auxTime.map(()=>20),precipitation_member01:auxTime.map((_,h)=>h===10?-0.01:0)}};
  w.fetch=async u=>String(u).includes("ensemble-api")?ok(eu):originalFetch(u);await w.fetchForecast();const en=w.detailPayload().ensemble;
  T("ENS構造的未提供だけ分離",en.meta.unavailableSeries.length===1&&en.meta.unavailableSeries[0]==="cloud_cover_low_member01"&&text().includes("ENS単位未定義・全欠測 1系列"));
  T("ENS未定義単位の数値は拒否",en.cloudLow[1].every(v=>v===null)&&en.meta.warnings.includes("cloud_cover_low_member02:単位不一致"));
  T("ENS短い全nullは異常維持",en.meta.warnings.includes("cloud_cover_low_member03:配列長不一致")&&en.meta.warnings.includes("cloud_cover_low_member03:単位不一致"));
  T("ENS正常値と真の異常値は従来どおり",en.cloudLow[3].every(v=>v===20)&&en.precip[0][10]===null&&en.meta.warnings.includes("precipitation_member01:異常値"));
  q("#days").value="1";
  await useMock(j=>{alter(j,"weather_code",()=>0);alter(j,"precipitation",(x,h,mi)=>h===9&&mi===1?0.6:0);alter(j,"rain",(x,h,mi)=>h===9&&mi===1?0.6:0);alter(j,"snowfall",()=>0);});
  T("中央値0でも単独モデル降水MAXを保持",w.realPrecip(DATE,7,11).p.median===0&&w.realPrecip(DATE,7,11).p.max===0.6&&q("#tbl").querySelectorAll("td.weather")[1].textContent.includes("降水MAX")&&q("#tbl").querySelectorAll("td.precip")[1].querySelector(".num").textContent==="0.0");
  T("詳細に注意表示の定義と由来モデル",q("#band-detail").textContent.includes("中央値0mmでも表示")&&q("#band-detail-body").textContent.includes("8〜9時:G")&&q("#band-detail-body").textContent.includes("1h MAX 0.6mm"));
  await useMock(j=>{alter(j,"weather_code",()=>0);alter(j,"precipitation",()=>0);alter(j,"rain",()=>0);alter(j,"snowfall",()=>0);});
  T("全モデル降水ゼロなら降水MAXなし",!q("#tbl").textContent.includes("降水MAX"));
  await useMock(j=>{alter(j,"weather_code",()=>0);alter(j,"precipitation",(x,h,mi)=>mi===0?null:0);alter(j,"rain",()=>0);alter(j,"snowfall",()=>0);});
  T("降水ゼロでも欠測の注意は別表示",q("#tbl").querySelectorAll("td.weather")[1].textContent.includes("不足")&&!q("#tbl").querySelectorAll("td.weather")[1].textContent.includes("降水MAX"));
  T("降水の表見出しは合計と明示",q("#tbl th:nth-child(3)").textContent==="降水計 mm"&&q("#tbl th:nth-child(3)").title.includes("合計降水量"));
  T("日付が3見出しで一致",["#table-date","#band-detail summary","#detail-panel summary"].every(s=>q(s).textContent.includes(q(".day-tab.active").textContent)));
  T("注意情報の日付はコロン区切り",q("#band-detail summary").textContent==="⚠ 降水・注意情報の詳細："+q(".day-tab.active").textContent);
  T("日付境界の降水ピークは前日23〜24時",w.precipHourLabel("2026-07-05T00:00")==="7/4 23〜24時");
  T("短い日数ラベルを維持",q("#days").parentElement.querySelector("span").textContent==="日数");
  T("取得時刻とモデル更新時刻を区別",q("#meta").textContent.includes("モデル更新時刻不明")&&!q("#meta").textContent.includes("6h更新"));
  T("風の一致は的中保証ではない",!q("#spread-head").textContent.includes("高確度"));
  const lowC= j=>{alter(j,"cape",x=>x==null?null:0);alter(j,"convective_inhibition",x=>x==null?null:0);alter(j,"weather_code",()=>0);};
  const cinCard=()=>q("#cape .cape-card:last-child"), cinColor=()=>cinCard().querySelector(".cv").getAttribute("style");
  await useMock(lowC);
  T("CAPE全日3モデル安定・CIN0は中立色",cinColor()==="color:var(--mist)"&&cinCard().textContent.includes("CAPE小・単独評価なし")&&text().includes("0（蓋なし）"));
  T("CAPE低値の3カードは従来の青",[...q("#cape").children].slice(0,3).every(e=>e.querySelector(".cv").getAttribute("style")==="color:var(--sky)"));
  await useMock(j=>{lowC(j);j.hourly.cape_icon_seamless[6]=100;});
  T("午前の単独モデルCAPE100でもCINは赤を維持",cinColor()==="color:var(--alert)");
  await useMock(j=>{lowC(j);j.hourly.weather_code_jma_msm[20]=95;});
  T("CAPE0でも生の雷信号があればCINは赤・注意保持",cinColor()==="color:var(--alert)"&&q("#tbl").textContent.includes("⚠ 雷"));
  await useMock(j=>{lowC(j);j.hourly.cape_gfs_seamless[12]=null;});
  T("CAPE部分欠測時はCINを中立化せず欠測を表示",cinColor()==="color:var(--alert)"&&q("#cape .cape-card").textContent.includes("一部欠測"));
  await useMock(j=>{lowC(j);j.hourly.convective_inhibition_gfs_seamless[10]=null;});
  T("CIN部分欠測は赤・欠測を維持",cinColor()==="color:var(--alert)"&&cinCard().textContent.includes("一部欠測"));
  await useMock(j=>{lowC(j);j.hourly.convective_inhibition_gfs_seamless.fill(null);});
  T("CIN全欠測は参考表示と混同しない",cinCard().textContent.includes("データなし")&&!cinCard().textContent.includes("単独評価なし"));
  await useMock(j=>{lowC(j);j.hourly.weather_code_jma_msm.fill(null);});
  T("MSM期間切れでもCAPE充足時は中立・不足警告は保持",cinColor()==="color:var(--mist)"&&q("#tbl").textContent.includes("不足"));
  T("モデル別日付はコロン区切り",q("#detail-panel summary").textContent==="🔎 モデル別データ："+q(".day-tab.active").textContent);
  console.log("== v3.4 実時間の突風・信号・欠測・検索 ==");
  const rowAt=i=>q("#tbl tbody").rows[i].textContent;
  const morning=()=>text().split("  午前(7-11時):")[1]?.split("  午後(")[0]||"";
  const input=(id,x)=>{q(id).value=x;q(id).dispatchEvent(new w.Event("input"));};
  const day2=j=>{for(const [k,a] of Object.entries(j.hourly))j.hourly[k]=a.concat(k==="time"?a.map(t=>t.replace(DATE,"2026-07-05")):a);};
  await useMock(j=>{
    alter(j,"wind_gusts_10m",(_,h,i)=>i===4&&h===7?27:i===1&&h===11?32:4);
    alter(j,"weather_code",(_,h,i)=>h===11&&i===4?67:0);
  });
  T("07時終端の突風は早朝、11時は午前",rowAt(0).includes("突27")&&rowAt(1).includes("突32")&&rowAt(2).includes("突4"));
  T("コピーの突風最大と由来も同じ実時間",morning().includes("突32")&&morning().includes("突G"));
  T("終端の着氷性降水を行動帯にも残す",rowAt(1).includes("着氷")&&morning().includes("11時:I"));
  T("最終夜の突風を完備と扱わない",text().includes("突風不足 4/5h"));
  T("JSONに突風の時間定義",w.detailPayload().gustConvention?.actionBand==="end_labels_(start,end]");
  q("#detail-panel").open=true;w.renderDetail();
  T("詳細は突風の終端モデルと時刻を表示",q("#detail-text").textContent.split("\n").some(t=>t.startsWith(" 午前 極値:")&&t.includes("突G@11")));
  q("#days").value="2";
  await useMock(j=>{day2(j);alter(j,"wind_gusts_10m",(_,h,i)=>h===24&&i===0?34:5);alter(j,"weather_code",(_,h,i)=>h===24&&i===1?96:0);});
  T("翌日00時の突風を前日の夜だけに反映",rowAt(4).includes("突34")&&rowAt(4).includes("雹")&&text().includes("07-05 00時:G"));
  q("#days-tabs").children[1].click();T("翌朝の突風に前夜を混ぜない",rowAt(0).includes("突5")&&!rowAt(0).includes("突34"));
  q("#days").value="1";
  await useMock(j=>{alter(j,"wind_gusts_10m",(x,h)=>h===11?null:x);alter(j,"cape",(x,h)=>h===8?null:x);});
  T("突風欠測の帯を特定",rowAt(1).includes("不足")&&morning().includes("突風不足 3/4h"));
  T("午後以外のCAPE不足を行動帯に残す",morning().includes("CAPE不足"));
  await useMock(j=>{alter(j,"cape",(x,h,i)=>i===1&&h===9?2800:x);});
  T("午前の高CAPEを標準文で見落とさない",morning().includes("CAPE最大2800")&&morning().includes("G@9"));
  await useMock(j=>{alter(j,"relative_humidity_800hPa",(x,h,i)=>x==null?null:h===8&&i===1?96:82);});
  T("前後が80台でも間の90%以上を保持",text().includes("08時96%"));
  await useMock(j=>{alter(j,"precipitation",(_,h)=>h===9?.02:0);alter(j,"rain",(_,h)=>h===9?.02:0);});
  T("微量を0.0mm表示しない",rowAt(1).includes("0.02")&&/09時: 風.*雨0\.02/.test(text()));
  await useMock(j=>{j.hourly.wind_speed_800hPa_gfs_seamless.splice(4,1);j.hourly.wind_speed_800hPa_gfs_seamless[9]=36;});
  T("途中で短くなった配列の誤った時刻対応を防止",w.detailPayload().byModel.gfs_seamless.wind_speed_800hPa.every(x=>x===null)&&q("#meta").textContent.includes("API応答異常"));
  await useMock(j=>{alter(j,"snowfall",(_,h,i)=>h===11&&i===4?.2:0);alter(j,"rain",(_,h,i)=>h===11&&i===1?null:0);});
  T("一部モデルの雪と雨欠測を表示",rowAt(1).includes("雪")&&morning().includes("降雪あり・雨雪種別不確実"));
  await useMock(j=>{alter(j,"convective_inhibition",(x,h)=>h===11?null:x);alter(j,"cape",(x,h)=>h===11?null:x);});
  T("CINとCAPEの部分欠測をコピーに明示",/CIN 対流の蓋.*一部欠測5\/6h/.test(text())&&/GFS.*一部欠測3\/4h/.test(text()));
  await useMock(j=>{alter(j,"convective_inhibition",()=>null);});
  T("CIN全欠測をコピーに明示",text().includes("CIN 対流の蓋：欠測"));
  const tagged=(name,e,s)=>{pickPreset(name);w.fetch=async url=>{
    if(String(url).includes("cyberjapandata2"))return ok({elevation:e,hsrc:"5m"});
    if(String(url).includes("/v1/forecast")){const j=mockForecast(Math.round(e));j.latitude=Number(latV());j.longitude=Number(lngV());s?.(j);return ok(j);}
    return originalFetch(url);
  };return w.fetchForecast();};
  await tagged("妙高",2442.5,j=>alter(j,"wind_speed_700hPa",()=>null));
  T("標高照合OKでも境界またぎを警告",w.demVerdict()?.ok&&text().includes("気圧面境界")&&q("#meta").textContent.includes("気圧面境界"));
  T("挟み帯で上側の風が欠ければ保留",rowAt(1).includes("不足")&&morning().includes("700hPa風不足"));
  T("登録と異なるRH面を確認できる",text().includes("比較RH700")&&w.detailPayload().levelCheck?.rhLevels.includes("700"));
  await tagged("火打",2449.7);T("DEMの整数丸めで境界を跨ぐ場合も警告",text().includes("気圧面境界"));
  await tagged("飯縄",1917.2);T("同一面なら境界警告なし",!text().includes("気圧面境界"));
  w.fetch=async u=>String(u).includes("cyberjapandata2")?ok({elevation:"1917m?",hsrc:"5m"}):originalFetch(u);
  await w.fetchForecast();T("不正標高の数値接頭辞で照合しない",!w.demVerdict()&&text().includes("Open-Meteo DEM"));
  w.fetch=originalFetch;pickPreset("飯縄");input("#qname","槍ヶ岳");input("#elev","1917");await w.fetchForecast();
  T("未選択の検索名＋標高編集で旧座標を復活させない",q("#copy").disabled&&!latV()&&!lngV()&&!text());
  input("#lat","36.5");await w.fetchForecast();T("片側の座標だけで旧地点と混ぜない",q("#copy").disabled);
  input("#lng","138.1");await w.fetchForecast();T("両座標入力後は指定地点",!q("#copy").disabled&&w.detailPayload().request.name==="指定地点"&&!q("#qname").value);
  for(const query of ["岩手山","秋田駒ヶ岳","北海道駒ヶ岳","岩手県 岩手山","秋田駒ヶ岳 1,637m"]){
    input("#qname",query);await w.geocode();
    const hit=q("#cand .cand-btn");
    T("県名を含む山名 "+query,q("#cand").querySelectorAll(".cand-btn").length===1&&hit.textContent.includes(query.includes("岩手")?"岩手山":query.includes("秋田")?"秋田駒ヶ岳":"駒ヶ岳"));
  }
  w.fetch=originalFetch;pickPreset("飯縄");
  w.fetch=async u=>String(u).includes("ensemble-api")?ok({hourly:{time:auxTime,precipitation_member01:auxTime.map(()=>0),temperature_2m_member01:auxTime.map(()=>10),temperature_2m_member02:auxTime.map(()=>10)}}):originalFetch(u);
  await w.fetchForecast();T("ENS変数別の少数分母を全数有効時にも明示",text().includes("午前0%(有効1/1)"));
  w.fetch=async u=>String(u).includes("ensemble-api")?ok({hourly:{time:auxTime,precipitation_member01:auxTime.map((_,h)=>h===21?1:null),wind_speed_850hPa_member01:auxTime.map((_,h)=>h===8?19:null)}}):originalFetch(u);
  await w.fetchForecast();
  T("ENS全員が部分陽性でも部分時刻を注記",text().includes("夜100%(有効1/1)〔部分到達1〕"));
  T("ENSの風で完全メンバー0でも既知の超過を保持",text().includes("風850hPaピーク幅欠測")&&text().includes("≥15を100%"));
  w.fetch=originalFetch;
  await tagged("妙高",2442.5,j=>{alter(j,"relative_humidity_800hPa",x=>x==null?null:55);alter(j,"cloud_cover_low",()=>5);});
  T("境界跨ぎは乾き側でも好条件を保留",text().includes("■ 雲海(早朝4-9時): 判定保留")&&!text().includes("展望良好"));
  pickPreset("飯縄");
  await useMock(j=>{alter(j,"snowfall",(_,h,i)=>i===1&&[8,9].includes(h)?.1:0);});
  T("同一モデルの少量降雪が帯で閾値を超えれば保持",rowAt(1).includes("雪"));
  await useMock(j=>{alter(j,"snowfall",(_,h,i)=>h===8&&i===1||h===9&&i===4?.1:0);});
  T("別モデルの降雪片を合算しない",!rowAt(1).includes("雪"));
  w.fetch=async u=>String(u).includes("ensemble-api")?ok({hourly:{time:auxTime,wind_speed_850hPa_member01:auxTime.map((_,h)=>h>=11?8:null),wind_speed_700hPa_member01:auxTime.map(()=>21)}}):originalFetch(u);
  await w.fetchForecast();
  T("ENS風の代用面は対象時間帯で選び、面名を併記",/ばらつき午前.*風700hPa/.test(text())&&/ばらつき午後.*風850hPa/.test(text()));
  await useMock(j=>{j.timezone="";});
  T("空文字のタイムゾーンはJSTとみなさない",q("#copy").disabled);
  let reference=DATE;
  w.forecastDate=()=>reference;
  w.fetch=async u=>{if(String(u).includes("ensemble-api"))reference="2026-07-05";return originalFetch(u);};
  await w.fetchForecast();
  T("取得途中のJST日付変更で誤った初日を確定しない",q("#copy").disabled&&q("#status").textContent.includes("日付が変わり"));
  w.forecastDate=()=>DATE;w.fetch=originalFetch;
  T("登録山名の地名ヒント処理を分離",w.parseQuery("笠ヶ岳 長野 2898m").prefHint==="長野"&&w.parseQuery("笠ヶ岳 長野 2898m").elevHint===2898&&w.parseQuery("岩手山").prefHint===null);
  T("DEMのエラー文字列とゼロを区別",w.decimal("-----")===null&&w.decimal("0")===0&&w.decimal("")===null&&w.decimal([42])===null);
  pickPreset("笠ヶ岳");
  const kasa=sm("北アルプス笠ヶ岳")[0];
  T("岐阜の笠ヶ岳プリセットは登録座標・標高と一致",kasa[5]===2898&&Number(latV())===kasa[1]&&Number(lngV())===kasa[2]&&q("#preset").selectedOptions[0].textContent.includes("2,898m"));
  T("志賀高原笠ヶ岳と北アルプス笠ヶ岳を区別",sm("志賀高原笠ヶ岳")[0][5]===2076&&sm("笠ヶ岳").length===2);
  const master=JSON.parse(htmlForAudit().match(/const MEIZAN = (\[\[.*?\]\]);/s)[1]);
  function htmlForAudit(){return w.document.querySelector("script").textContent;}
  T("331座と全別名が検索を往復しても元の地点を保持",master.length===331&&master.every(([name,lat,lon,,aliases])=>[name,...aliases].every(a=>sm(w.parseQuery(a).nameQ).some(m=>m[1]===lat&&m[2]===lon))));
  pickPreset("飯縄");
  console.log(`\n結果: ${pass} passed / ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("HARNESS ERROR:", e); process.exit(2); });
