import { beforeEach, expect, test } from "nsh/test";
import { open } from "./openApp";
import { Storage } from "nsh";
import { Library } from "xbox-native";
import { recapBounds, recapRows } from "../src/services/recap";

const data = {
  lang: "zh-CN", settings: { online: false }, home: { collapsed:true },
  games: [
    {id:"a", name:"Apex", owned:true, supportedLanguages:["en-US","zh-CN"], source:"xbox"},
    {id:"b", name:"Berry", supportedLanguages:["en-US"], source:"xbox"},
  ],
  marks:{a:{later:1, note:"personal"}},
  hidden:{ "m:one":{name:"One"}, "m:two":{name:"Two"} },
};
const options = { width:1050, height:780, storage:{testLibrary:JSON.stringify(data)} };
const backup = (raw:object) => JSON.stringify({app:"xbox-metacritic",data:raw});
beforeEach(async () => { await Storage.setItem("test.redb", "memory"); });

test("a custom list restores search and language, and a chip only removes its filter", async () => {
  const app = await open("../App.tsx", options);
  await app.type("id:search", "apex");
  await app.press("id:filters");
  await app.press("id:list-language");
  await app.press("任意中文");
  await app.type("id:list-name", "Weekend");
  await app.press("id:list-save");
  await app.waitFor("id:list-apply-Weekend");
  await app.press("id:list-apply-Weekend");
  await app.waitFor("id:remove-language");
  await app.press("id:remove-language");
  await app.waitUntil(() => !app.shows("id:remove-language"));
  expect(app.shows("id:game-b")).toBe(false);
  const reopened = await open("../App.tsx",{...options,storage:app.storage()});
  await reopened.waitFor("id:game-b");
  await reopened.press("id:filters");
  await reopened.press("id:list-apply-Weekend");
  await reopened.waitFor("id:remove-language");
  expect(reopened.shows("id:game-b")).toBe(false);
});

test("a manual finish preserves Play Later, tags and individual unhide work", async () => {
  const app = await open("../App.tsx",options);
  const saved = () => JSON.parse(app.storage().testLibrary);
  await app.press("id:game-a");
  await app.press("id:play-status");
  await app.press("已通关");
  await app.type("id:tag-name","合作");
  await app.press("id:add-tag");
  await app.waitUntil(() => saved().marks.a.tags?.[0] === "合作");
  expect(saved().marks.a.status).toBe("finished");
  expect(saved().marks.a.later).toBe(1);
  await app.press("id:close");
  await app.press("id:settings");
  await app.press("id:hidden-list");
  await app.press("id:unhide-m:one");
  await app.waitUntil(() => saved().hidden["m:one"] == null);
  expect(saved().hidden["m:two"].name).toBe("Two");
  await app.press("id:close");
  await app.waitFor("id:game-m:one");
});

test("switching accounts isolates private data and restores it after restart", async () => {
  const app=await open("../App.tsx",{...options,storage:{testLibrary:JSON.stringify({...data,account:{gamertag:"A",xuid:"42"}})}});
  app.onDialog(d=>d.buttons[1]);
  await app.press("id:settings");
  await app.press("id:profiles");
  await app.press("id:new-profile");
  await app.waitFor("id:titles");
  const saved=JSON.parse(app.storage().testLibrary);
  expect(saved.games.length).toBe(0);
  expect(saved.marks).toEqual({});
  const fresh=await open("../App.tsx",{...options,storage:app.storage()});
  fresh.onDialog(d=>d.buttons[1]);
  await fresh.press("id:settings");
  await fresh.press("id:profiles");
  await fresh.press("id:switch-42");
  await fresh.waitFor("id:game-a");
  expect(JSON.parse(fresh.storage().testLibrary).marks.a.note).toBe("personal");
});

test("device preview, export and commit resolve a single replacement edition consistently", async () => {
  const standard = { id: "p:A", productId: "A", name: "Base", source: "xbox" };
  const deluxe = { id: "p:B", productId: "B", name: "Deluxe", source: "xbox", baseProductIds: ["A"] };
  for (const [source, target] of [[standard, deluxe], [deluxe, standard]]) {
    await Library.restore(backup({ games: [source], marks: { [source.id]: { note: "incoming" } } }));
    const incoming = await Library.personalData();
    await Library.restore(backup({ games: [target], marks: { [target.id]: { note: "local" } } }));
    expect(await Library.mergePersonal(incoming, "preview")).toEqual({ count: 1, conflicts: 1 });
    expect(JSON.parse(await Library.backup()).data.marks[target.id].note).toBe("local");
    await Library.mergePersonal(incoming, "remote");
    expect(JSON.parse(await Library.backup()).data.marks).toEqual({ [target.id]: { note: "incoming" } });
  }
});

test("device merge preserves edits on both sides and propagates removal",async()=>{
  await Library.restore(backup(data));
  await Library.edit("rate",{id:"a",rating:8});
  await Library.edit("toggle",{id:"a",key:"later"});
  const incoming=await Library.personalData();
  expect(incoming.includes("Apex")).toBe(false);
  await Library.restore(backup(data));
  await Library.edit("tags",{id:"a",tags:["RPG"]});
  await Library.mergePersonal(incoming,"remote");
  const result=JSON.parse(await Library.backup()).data;
  expect(result.marks.a).toEqual({rating:8,tags:["RPG"],note:"personal"});
  expect((await Library.mergePersonal(incoming,"preview")).count).toBe(0);
});

const day = (m:number) => new Date(2026,m-1,4).getTime();
const history = {since:day(1),log:[2,3].map(m=>({at:day(m),changes:[{id:"a",name:"Apex",minutes:10*m,achievements:1,points:10,added:false}]}))};
const older = { id:"a", name:"Apex", lastPlayed:"2025-10-12T08:15:00.1234567Z", acquired:"2024-04-13T04:00:00Z",
  minutes:180, ach:{cur:3,gs:50,total:20,gsTotal:1000} };

test("recap rows show the favorite but leave missing achievement counters unknown", async () => {
  await Library.restore(backup({ games:[{...data.games[0],lastPlayed:older.lastPlayed}], activity:history,
    marks:{a:{status:"finished",statusAt:day(3),rating:9}} }));
  const snapshot = (await Library.observe())()!;
  const annual = recapRows(snapshot.recap(recapBounds(2026, 0)));
  expect(annual.length).toBe(5);
  expect(annual[4][1]).toBe("Apex");
  const missing = recapRows(snapshot.recap(recapBounds(2025, 0)));
  expect([missing[0][1], missing[3][1]]).toEqual(["1", "—"]);
});

test("the full-year poster shows library totals when the selected year predates sync history", async () => {
  const app = await open("../App.tsx", { ...options, storage:{testLibrary:JSON.stringify({
    ...data, games:[{...older, source:"xbox"}], activity:history,
    orders:[{ orderDate:"2025-03-12T00:00:00Z", orderState:"Purchased", currencyCode:"USD", totalAmount:10,
      orderLineItems:[{productId:"9NBFGKQLMV33", skuId:"1", billingState:"Charged", paidAmount:10}] }],
  })} });
  await app.press("id:stats");
  expect(app.shows("我的总游玩时长")).toBe(true);
  await app.press("id:report-recap");
  await app.press("id:recap-year");
  expect(app.shows("text:2024")).toBe(true);
  await app.press("text:2025");
  const poster = () => app.accessibility("id:recap-poster")!.name;
  const hasPlaytime = () => /时长|小时|分钟|游玩最久|最爱类型/.test(poster() + app.texts().join(" "));
  expect(hasPlaytime()).toBe(false);
  expect(poster()).toContain("已玩 1");
  expect(poster()).toContain("累计成就 3  ·  50 G");
  expect(poster().includes("USD")).toBe(false);
  await app.press("显示消费金额");
  expect(poster()).toContain("美国");
  expect(poster()).toContain("美元");
  expect(poster()).toContain("10.00");
  expect(app.shows("10月")).toBe(true);
  await app.press("id:recap-year");
  await app.press("text:2026");
  expect(hasPlaytime()).toBe(false);
  expect(poster().includes("USD")).toBe(false);
  expect(poster()).toContain("新增成就 2  ·  20 G");
  await app.press("id:recap-month");
  await app.press("二月");
  expect(hasPlaytime()).toBe(false);
  expect(poster()).toContain("新增成就 1  ·  10 G");
  await app.press("id:report-history");
  expect(app.texts().join(" ")).toContain("+30 分钟");
});

test("history loads additional entries and changes independently and clears details on selection", async () => {
  const change = history.log[0].changes[0];
  const log = Array.from({length:9}, (_, i) => ({ at:day(i+1), changes:i === 8
    ? Array.from({length:33}, (_, j) => ({ ...change, id:`m:${j}`, name:`Title ${j}` }))
    : i === 0 ? [change] : [] }));
  const app = await open("../App.tsx", { ...options, height:2500, storage:{testLibrary:JSON.stringify({
    ...data, activity:{since:day(1),log},
  })} });
  await app.press("id:stats");
  await app.press("id:report-history");
  expect(app.shows("Title 0")).toBe(true);
  expect(app.shows("Title 32")).toBe(false);
  expect(app.shows("id:sync-entry-8")).toBe(false);
  await app.press("id:sync-more-changes");
  expect(app.shows("Title 32")).toBe(true);
  await app.press("id:sync-entry-1");
  expect(app.shows("Title 0")).toBe(false);
  await app.press("id:sync-more");
  await app.press("id:sync-entry-8");
  expect(app.shows("Apex")).toBe(true);
  expect(app.shows("id:sync-more")).toBe(false);
});

test("open the recap, changes and spending on a phone",async()=>{
  const app=await open("../App.tsx",{platform:"android",width:360,height:740,storage:{testLibrary:JSON.stringify({...data,activity:history})}});
  await app.press("id:stats");
  await app.press("id:report-recap");
  await app.waitFor("id:export-recap");
  expect(app.texts().some(text => text.includes("时长"))).toBe(false);
  await app.press("id:report-history");
  await app.waitFor("id:sync-entry-0");
  expect(app.shows("Apex")).toBe(true);
  await app.press("id:report-spending");
  await app.waitFor("id:spending-report");
});
