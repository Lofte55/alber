(()=>{
const repeat=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('')
const rect=(x,y,w,h,c,r=0)=>`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}" rx="${r}"/>`
const group=(x,y,s)=>`<g transform="translate(${x} ${y})">${s}</g>`
const motion=(x,y,t,s)=>`<g><animateTransform attributeName="transform" type="translate" from="0 0" to="${x} ${y}" dur="${t}s" repeatCount="indefinite"/>${s}</g>`
const ink='#232428',orange='#ff5a00',grey='#c4c5c9'
const wheel=(x,y)=>`<circle cx="${x}" cy="${y}" r="10" fill="#151518"/><circle cx="${x}" cy="${y}" r="6" fill="#6a6b70"/><circle cx="${x}" cy="${y}" r="3" fill="#35363b"/>`
const lamp=`<path d="M0 0V-155l-17 -17h-15m32 17 17 -17h15" fill="none" stroke="#55565c" stroke-width="3"/>`+rect(-37,-175,22,6,ink)+rect(15,-175,22,6,ink)
const brand=document.querySelector("header .logo svg")
const truck=group(-300,0,rect(0,0,175,59,'#efeff0',2)+rect(0,54,175,5,grey)+rect(0,60,238,7,ink)+`<path d="M180 62V7h32l18 28v27Z" fill="${orange}"/><path d="M198 13h14l12 23h-26Z" fill="${ink}"/><g transform="translate(36 15) scale(.36)">${brand.innerHTML}</g>`+wheel(21,68)+wheel(45,68)+wheel(159,68)+wheel(209,68))
const text=(x,y,label,size,color=ink)=>`<text x="${x}" y="${y}" font-weight="800" font-size="${size}" fill="${color}">${label}</text>`
const tank=rect(92,0,36,18,ink)+rect(84,0,52,5,grey)+rect(11,12,198,68,'url(#metal)',34)+rect(26,41,168,6,orange)+
 repeat(2,i=>rect(48+i*119,12,5,68,'#0003'))+text(65,36,'KZ',16)+rect(115,4,3,77,ink)+rect(131,4,3,77,ink)+repeat(10,i=>rect(117,9+i*7,16,2,ink))
const hopper=`<path d="M10 15h200v43l-18 20H28L10 58Z" fill="${orange}"/>`+
 repeat(4,i=>group(16+47*i,20,`<path d="M0 0h43L29 51H15Z" fill="#0002"/>`+rect(0,0,4,44,'#ffffff50')))+rect(8,10,204,7,ink)+text(22,41,'52804163',12,'white')
// Arched roof, sliding door on a rail and ventilators.
const covered=rect(12,9,196,67,'#56585e')+
 `<path d="M8 12Q12 -3 37 -3H183Q208 -3 212 12Z" fill="#92949a"/>`+
 rect(8,10,204,5,ink)+repeat(2,i=>group(16+127*i,16,
   repeat(3,j=>rect(j*30,0,4,59,'#37383e'))+rect(10,5,43,12,ink)+
   repeat(3,j=>rect(13,7+j*4,37,1,grey))))+
 rect(73,17,74,4,ink)+rect(78,21,64,53,orange)+
 `<path d="M81 24l58 46m0-46L81 70" stroke="#b74100" stroke-width="4"/>`+
 rect(76,44,68,5,'#ff853f')+rect(134,38,4,16,ink)+text(24,49,'KZ',15,'white')+
 text(151,63,'24580176',10,'white')

// Low open sides leave the uneven coal load visible above the rim.
const gondola=`<path d="M16 41L32 26 43 24 57 15 70 19 79 16 102 26 123 17 137 20 149 13 163 19 173 18 202 41Z" fill="#303136"/>
 <path d="M30 37L58 18 48 29 66 26 81 38M120 38L149 16 137 34 164 23 189 38" fill="#515258"/>`+
 rect(11,36,198,40,'#d84c00')+rect(9,33,202,5,ink)+
 repeat(9,i=>rect(13+i*23.5,38,6,37,'#a43700')+rect(13+i*23.5,38,3,37,'#ff853f'))+
 rect(24,47,60,17,'#d84c00')+text(26,59,'63204819',11,'white')+
 rect(179,47,11,12,'#ffdfc0')

// Long steel pipes secured with bands and uprights on a flat wagon.
const flatbed=repeat(3,i=>rect(15,29+i*15,190,15,'url(#metal)',4)+rect(14,41+i*15,192,3,'#48494f'))+
 repeat(2,i=>rect(64+86*i,28,6,47,orange))+
 repeat(4,i=>rect(21+58*i,24,5,51,ink)+rect(21+58*i,24,5,6,orange))+
 rect(10,72,200,6,orange)

const cars=[covered,gondola,tank,hopper,flatbed]
const pitch=220
const cycle=cars.length*pitch
const chassis=rect(0,79,pitch,6,ink)+rect(9,75,202,11,'#414247')+
 repeat(2,k=>group(27+131*k,0,wheel(0,94)+wheel(35,94)+rect(-5,85,45,8,ink)+rect(-5,77,12,4,'#ffb056')))
const train=repeat(1+Math.ceil(1440/cycle),j=>group(cycle*(j-1),0,
 cars.map((body,i)=>group(pitch*i,0,body+chassis)).join('')))
function forklift(distance,duration){
 const move=(values,s)=>`<g><animateTransform attributeName="transform" type="translate" values="${values}" keyTimes="0;.12;.5;.62;.9;1" dur="${duration}s" repeatCount="indefinite"/>${s}</g>`
 const pallet=rect(89,58,55,5,'#98693e')+repeat(3,i=>rect(91+i*23,63,7,4,'#735032'))+
 repeat(4,i=>group(90+i%2*27,20+Math.floor(i/2)*19,rect(0,0,26,18,'#e1b17d',1)+rect(10,0,6,9,'#ffdda8')))
 const load=move('0 8;0 -6;0 -6;0 8;0 8;0 8',rect(80,67,67,3,ink)+
 `<g><animate attributeName="opacity" values="0;1;1;0;0" keyTimes="0;.04;.61;.66;1" dur="${duration}s" repeatCount="indefinite"/>${pallet}</g>`)
 const body=`<path d="M21 55L29 9H60L73 56" fill="#ffffff99" stroke="${ink}" stroke-width="5"/><path d="M4 69V43H44L52 55H77V71H10Z" fill="${orange}"/><circle cx="43" cy="26" r="7" fill="${ink}"/><path d="M43 36v13l13 3m-13-16 15 5" fill="none" stroke="${ink}" stroke-width="7"/>`+
 rect(25,5,41,6,ink)+rect(29,0,7,5,orange)+rect(78,0,6,76,ink)+rect(7,49,19,4,ink)+wheel(18,69)+wheel(66,69)
 return move(`0 0;0 0;${distance} 0;${distance} 0;0 0;0 0`,body+load)
}
document.querySelector('#scene').innerHTML=`<svg viewBox="0 0 1440 430" xmlns="http://www.w3.org/2000/svg">
<defs><linearGradient id="metal" x2="0" y2="1"><stop stop-color="#aaaab0"/><stop offset=".26" stop-color="#fafafa"/><stop offset="1" stop-color="#939499"/></linearGradient>
<pattern id="walls" width="6" height="6" patternUnits="userSpaceOnUse">${rect(0,0,2,6,'#0001')}</pattern></defs>
<path fill="#f3f3f5" d="M0 160L100 115 244 199 365 164 451 211 578 180 725 236 825 202 850 210 950 168 1000 185 1190 96 1440 160V330H0Z"/>
${repeat(52,i=>{const h=38+Math.sin(i*13)*31+Math.cos(i*7)*18;return rect(i*29,268-h,31,h+50,'#e7e7ea')})}
${motion(65,0,16,repeat(24,i=>rect(i*65-65,290,65,5,'#ddd')))}
${repeat(5,i=>group(445+i*27,140+Math.sin(i*2)*15,`<path d="M0 0q6 -1 9 5q3 -6 10 -7" fill="none" stroke="#57575d" stroke-width="1.6"/>`))}
${group(94,263,lamp)+group(382,263,lamp)+group(808,263,lamp)}
${rect(0,266,1440,164,'#dedee1')+repeat(52,i=>rect(28*i,270,20,5,'#aaaab0'))+rect(0,266,1440,5,ink)}
${group(0,162,motion(cycle,0,cycle/22,train))}
<path d="M855 146L1148 48 1445 146V310H855Z" fill="#e3e3e6"/><path d="M855 146L1148 48 1445 146V310H855Z" fill="url(#walls)"/>
<path d="M848 146L1148 48 1450 146" stroke="${ink}" stroke-width="10" fill="none"/>
${rect(855,155,585,8,orange)+rect(855,171,585,23,'#4a4b51')+repeat(24,i=>rect(855+26*i,171,4,23,'#ccc'))}
${group(1075,99,'<g transform="scale(.46)">'+brand.querySelector('path[fill="#ff5800"]').outerHTML+'</g>')+text(1112,132,'СВХ',45)}
${repeat(4,i=>group(879+i*143,212,rect(0,0,119,98,ink)+rect(5,5,109,89,'#42434a')+repeat(i===0||i===2?2:10,j=>rect(5,5+j*9,109,8,'#909196'))+rect(-3,-5,125,7,ink)+text(48,-7,'0'+(i+1),12)+repeat(2,k=>rect(k*111,65,8,33,orange))))}
${rect(0,319,1440,4,'white')+group(584,235,forklift(232,10))}
<g transform="translate(1440 235) scale(-1 1)">${forklift(108,8)}</g>
${rect(0,336,1440,94,'#eeeef0')+repeat(25,i=>rect(i*60,393,32,4,'white'))}
${group(0,335,`<g><animateTransform attributeName="transform" type="translate" from="-260 0" to="1540 0" begin="-6s" dur="21s" repeatCount="indefinite"/>${group(300,0,truck)}</g>`)}
</svg>`
})()
