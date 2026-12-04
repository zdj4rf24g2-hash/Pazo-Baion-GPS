// Ejecutar con Node.js desde el ZIP descomprimido. Datos enteramente sintéticos.
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const db=new Map(),localStorage={getItem:k=>db.get(k)||null,setItem:(k,v)=>db.set(k,v),removeItem:k=>db.delete(k)};
let requests=[];
const context=vm.createContext({console,localStorage,document:{getElementById:()=>({hidden:true}),querySelector:()=>null},navigator:{},alert:()=>{},confirm:()=>true,prompt:()=> '0',setTimeout,clearTimeout,window:{addEventListener:()=>{}},Date,Math,JSON,Map,Set,WeakSet,Number,Array,Object,String,Promise,URLSearchParams,fetch:async url=>{requests.push(url);return {ok:true,json:async()=>({current:{wind_speed_10m:0,wind_direction_10m:270,wind_gusts_10m:4,time:'2026-12-04T18:00'}})}}});
vm.runInContext(fs.readFileSync('reliability-v99.js','utf8'),context);context.PBGPS99=context.window.PBGPS99;
const code=fs.readFileSync('app.js','utf8').replace('  window.addEventListener("load", init);','  window.test={state, classifyPoint, appendGpsPointToWork, routeSections, checkExecutionGap, closeInterruptedWork, resolveInterruption, workTimeline, timelineWallMs, windCoordinatesForWork, recordAutomaticWind};');
vm.runInContext(code,context);vm.runInContext(fs.readFileSync('report-map-v991.js','utf8'),context);
const t=context.window.test,m=context.window.PBGPSReportMap,now=Date.now();
const f={type:'Feature',properties:{name:'Prueba sintética'},geometry:{type:'Polygon',coordinates:[[[-3,40],[-2.999,40],[-2.999,40.002],[-3,40.002],[-3,40]]]}};
async function main(){
 const checks={};
 const w={id:'synthetic',type:'Aplicación de fitosanitarios',status:'trabajando',parcelFeature:f,startedAt:now-120000,events:[{type:'Comienzo',at:new Date(now-120000).toISOString()}],segments:[],stopLog:[]};
 t.closeInterruptedWork(w,now-90000,'Interrupción del navegador');
 let tl=t.workTimeline(w,now-30000);checks.pendingTime=tl.activeMs===30000&&tl.stoppedMs===0&&t.timelineWallMs(tl)===90000;
 checks.technicalEvent=w.events[1].type==='Interrupción técnica';
 t.resolveInterruption(w,now-30000);w.events.push({type:'Continuar',at:new Date(now-30000).toISOString()},{type:'Fin',at:new Date(now).toISOString()});w.status='finalizado';w.finishedAt=now;
 tl=t.workTimeline(w,now);checks.confirmedPause=tl.activeMs===60000&&tl.stoppedMs===60000&&t.timelineWallMs(tl)===120000&&tl.stops[0].technicalInterruption;
 const gps={id:'test-gps',status:'trabajando',type:'Desbroce',startedAt:now-60000,lastGpsAt:now-50000,routeFormat:99,routePart:1,events:[],segments:[],stopLog:[],pointsOriginal:[],pointsClean:[],distanceM:0,gpsStats:{best:Infinity,worst:0,sum:0,count:0,discarded:0,doubtful:0}};
 t.state.work=gps;t.state.lastHeartbeatAt=now-1000;t.checkExecutionGap(now);checks.noGpsStillWorking=gps.status==='trabajando'&&gps.gpsGapOpen===true;
 t.appendGpsPointToWork({lat:40,lng:-3,accuracy:4,time:now-10000});t.appendGpsPointToWork({lat:40,lng:-3,accuracy:1500,time:now-5000});t.appendGpsPointToWork({lat:40.001,lng:-3,accuracy:5,time:now-1000});checks.noBridgeAfterBadGps=gps.distanceM===0&&gps.pointsClean.length===2&&gps.pointsClean[0].routePart!==gps.pointsClean[1].routePart;
 t.state.currentPos={lat:43,lng:-8,accuracy:2,time:now};const weather={id:'weather',type:'Aplicación de fitosanitarios',status:'trabajando',parcelFeature:f,windReadings:[]};
 const loc=t.windCoordinatesForWork(weather);checks.windParcelNotTerminal=Math.abs(loc.lat-40)<.01&&Math.abs(loc.lng+3)<.01;
 await t.recordAutomaticWind('inicio',{},weather);await t.recordAutomaticWind('periodico',{},weather);checks.noDuplicateWind=requests.length===1&&weather.windReadings.length===1&&weather.windReadings[0].kmh===0&&weather.windReadings[0].modelled;
 weather.windReadings[0].at=new Date(Date.now()-31*60000).toISOString();await t.recordAutomaticWind('periodico',{},weather);checks.windAfter30Minutes=requests.length===2;
 const model=m.model({parcelFeature:f});const [x0,y0,x1,y1]=model.bounds;checks.mapEqualScale=Math.abs((x1-x0)/model.width-(y1-y0)/model.height)<1e-8;
 checks.mapWmsCrs=m.urlFor(model).includes('CRS=EPSG%3A3857');
 console.log(JSON.stringify(checks,null,2));assert(Object.values(checks).every(Boolean));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
