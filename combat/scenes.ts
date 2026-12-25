// Local, disposable examples. All commands go through the same session as a board deployment.
import type { Sandbox } from "./live";
import type { Preview } from "./layer";
import type { Mark } from "../src/store";
import type { Card, Order } from "./engine/engagement";
import { command } from "./engine/engagement.ts";
import { example, sampleMap } from "./session.ts";
import type { navigation } from "./navigation";

type Nav = ReturnType<typeof navigation>;
const pairs = {
  artillery:[162,235,3200,3955,4605], copper:[247,235,3200,3955,4605],
  mortar:[154,235,3875,3955,4605], rockets:[11,235,3200,3955,4605],
  tulip:[98,235,3875,3955,4605], laser:[19,235,3875,3955,4605],
  duel:[105,10,4475,3871,5170], aps:[8,13,4400,3871,5130],
  airlift:[7,122,3990,3947,3950], lift:[235,122,3972,3947,3937],
  relock:[8,235,4300,3934,5030], kornet:[459,235,4675,3850,5175],
  radar:[12,7,3875,3955,4605], popup:[8,235,4350,3850,5080],
} as const;

export function scenario(name: string, preview: Preview) {
  if (preview.map !== sampleMap) throw new Error("请先加载半岛地图");
  const pair = Object.hasOwn(pairs,name) ? pairs[name as keyof typeof pairs] : undefined;
  const orders = new Map<string,Order>();
  let selected = "outside";
  let camera = { t:[4015,3911] as [number,number], h:178, o:[0,160,157] as [number,number,number] };
  function unit(id:string,unitId:number,x:number,y:number,enemy=false): Mark {
    return { id,unitId,map:sampleMap,type:"unit",color:enemy?"enemy":"own",pts:[[x,y]],
      yaw:enemy?Math.PI/2:-Math.PI/2,at:0 };
  }
  async function prepare(cards:Map<number,Card>,nav:Nav):Promise<Mark[]> {
    if (["cas","su25t","bombing","cruise","guided"].includes(name)) {
      const auto=name==="cas" || name==="su25t", cruise=name==="cruise", laser=name==="guided";
      const x=cruise?1180:2630, y=3955;
      const plane=unit("blue",name==="su25t"?374:auto?307:cruise?293:laser?292:285,x,y);
      const marks=[plane,...[0,1,2,3].map(i=>unit(i?"truck-"+i:"red",235,4570+i*115,y,true))];
      if(auto || laser) marks.push(unit("observer",51,4200,y+45));
      if(auto) orders.set("blue",{kind:"move",path:[[x,y],[5330,y]]});
      selected="blue";
      const h=cruise?2800:1740;
      camera={t:[cruise?3100:3820,y],h,o:[0,h*1.1,h*.65]};
      return marks;
    }
    if (name==="airshow" || name==="intercept") {
      const pairs=name==="airshow" ? [[297,44],[283,169],[285,310],[289,315],[294,309],[291,465]] : [[283,169]];
      const marks:Mark[]=[];
      for (const [i,pair] of pairs.entries()) {
        const y=4400+(i-(pairs.length-1)/2)*460;
        for (const [side,id] of pair.entries()) {
          const x=side ? 6800+(i%2)*320 : 2200-(i%2)*320;
          const name=(side?"red-":"blue-")+i;
          marks.push(unit(name,id,x,y,!!side));
          orders.set(name,{kind:"attack",path:[[x,y],[side?3150:5850,y]]});
        }
      }
      selected="blue-0";
      camera={t:[4500,4330],h:3600,o:[0,3950,2360]};
      return marks;
    }
    if (name==="convoy") {
      const entry=preview.hf.data.info.spawns.find(p=>p.unit==="ground" && p.team===0);
      if (!entry) throw new Error("没有蓝方地面入口");
      const [x,y]=entry.p;
      camera={t:[x-90,y+110],h:360,o:[0,395,260]};
      return [];
    }
    if (pair) {
      const [a,b,x,y,end] = pair;
      const lift = name==="lift" || name==="airlift";
      const marks = [unit("blue",a,x,y),unit("red",b,end,y,!lift)];
      if (["artillery","copper","rockets","tulip","laser"].includes(name))
        marks.push(unit("spot",51,4120,4050));
      if (name==="relock") marks.push(unit("next",235,5020,3996,true));
      if (name==="lift") marks.push(unit("two",122,3936,3990));
      selected = name==="lift" ? "red" : "blue";
      const h=lift ? 290 : Math.max(720, Math.abs(end-x)*.91);
      camera={t:[(x+end)/2,y],h,o:[0,h*1.1,h*.65]};
      return marks;
    }
    if (!["garrison","assault","top"].includes(name)) {
      const rows = await example(cards,nav.grid,nav.route);
      selected="sample-1";
      camera={t:[4004,3946],h:355,o:[0,324,302]};
      return rows.map(u=>{
        if (u.order) orders.set(u.id,u.order);
        return unit(u.id,u.card.id,...u.pos,u.team==="B");
      });
    }
    const b = preview.garrisonAt([4002,3872]);
    if (!b?.canEnterNow) throw new Error("找不到示例驻楼点");
    const inside = {...unit("inside",57,b.x,b.y),roof:b.standH};
    if (name==="garrison") return [inside, unit("outside",57,3967,3925), unit("opponent",60,4074,3947,true)];
    return [inside,unit("outside",name==="top"?22:122,4020,name==="top"?3909:3914,true)];
  }
  function seed(world:Sandbox) {
    const rows = world.session.field;
    for(const u of rows) {
      const order=orders.get(u.id);
      if (order) command(u,structuredClone(order));
    }
    const u = rows.find(v=>v.id===selected);
    const target = rows.find(v=>v.id==="red");
    if (u && target) {
      const [x,y]=target.pos;
      if(name==="bombing") world.airStrike(u,[x,y],{mode:"bomb",end:[x+345,y]});
      if(name==="cruise") world.airStrike(u,[x+115,y],{mode:"precision",count:2});
      if(name==="guided") {
        const observer=rows.find(v=>v.id==="observer");
        if(observer) world.designate(observer,target);
        world.airStrike(u,[x+25,y],{mode:"precision",ammo:288});
      }
    }
    if (u && target && u.card.guns.some(g=>g.artillery)) {
      const [x,y]=target.pos;
      if(name==="mortar") void world.fireMission(u,[x,y-100],{ammo:"smoke",duration:"short",mode:"creeping",end:[x,y+100]});
      else void world.fireMission(u,target.pos,{ammo:"guided",duration:"short"});
    }
    return u ? [u] : [];
  }
  return { prepare,seed,get camera(){return camera;} };
}
