from pathlib import Path
import json,re
exec(Path('create.py').read_text().split("cards=''")[0])
folder=Path('rail-e')
folder.mkdir(exist_ok=True)
rail=data[3][2]
pair=data[9][2]
a=move(rail,0,-9*60/82,60/82)
rows=[]
options=[]
# Draw the letter on the same baseline and cap line as ALB and R.
speed=path('M0 0H57L50 14H0ZM0 46H57L50 60H0Z')+path('M0 23H49L42 37H0Z',orange)
track=path('M0 0H56V13H0ZM0 47H56V60H0ZM4 12H16V48H4ZM25 12H32V48H25ZM44 12H51V48H44Z').replace('evenodd','nonzero')+path('M0 23H47V19L57 30 47 41V37H0Z',orange)
fork=path('M0 0H55V13H15V47H55V60H0Z')+path('M0 47H16L32 23H55V36H39L23 60H0Z',orange)
for slug,num,name,desc,letter in [
 ('E1','E1','Три линии','Две параллельные линии и оранжевая перекладина. Наклон срезов задаёт движение.',speed),
 ('E2','E2','Путь сверху','Две рельсовые нити, шпалы и стрелка по центру. Самая буквальная версия.',track),
 ('E3','E3','Ответвление','Оранжевый путь отходит от нижнего рельса и образует среднюю перекладину E.',fork),
 ('04A','04А','Рельсы вместо A','Предыдущий вариант для сравнения. Знак открывает слово.',None)]:
    if letter:
        prefix,w=word('ALB',gap=5)
        logo=svg(move(prefix+move(letter,w+6)+move(word('R')[0],w+68),3,3),w+131,66,name)
        sign=move(letter,11,8,1.4)
    else:
        tail,w=word('LBER',gap=5)
        logo=svg(move(a+move(tail,76),3,3),w+82,66,name)
        sign=rail
    symbol=svg(sign,100,100,name)
    options.append([num,logo])
    for key,art in [('word',logo),('icon',symbol)]:
        for variant,v in [('color',art),('mono',mono(art)),('reverse',art.replace(ink,'#ffffff'))]:
            (folder/f'ALBER-{slug}-{key}-{variant}.svg').write_text(v)
    rows.append(f'<article><div class="copy"><b>{num}</b><h2>{name}</h2><p>{desc}</p></div><div class="big">{logo}</div><aside><div>{symbol.replace(ink,"#ffffff")}</div><div>{mono(symbol)}</div></aside></article>')
board='''<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ALBER — Рельсы в E</title>
<style>*{box-sizing:border-box}body{font:18px Arial;margin:0;background:#f4f4f5;color:#131417;padding:40px}main{max-width:1440px;margin:auto}header,article,aside{display:flex;align-items:center;justify-content:space-between}header{padding:0 6px 14px}h1{font-size:32px;letter-spacing:-1.4px;margin:0}a{color:inherit;font-weight:bold;text-decoration:none}article{background:white;border-radius:26px;margin-top:16px;padding:28px 42px;gap:5%;min-height:210px}.copy{width:24%}b{color:#bc4200}h2{letter-spacing:-1px;font-size:25px;margin:10px 0}p{color:#616168;font-size:17px;line-height:1.4;margin:0}.big{flex:1}svg{width:100%;display:block}aside{gap:16px}aside div{background:#141518;border-radius:22px;width:84px;padding:11px}aside div+div{width:44px;padding:6px;background:#f4f4f5;border-radius:12px}
@media(max-width:900px){body{padding:16px}article{flex-direction:column;align-items:start;padding:24px;gap:28px}.copy,.big{width:100%}h1{font-size:23px}a{font-size:14px}aside div{width:60px;border-radius:16px}aside{align-self:center}}
</style><main><header><h1>ALBER / Рельсы в E</h1><a href="preview.html">Сравнить на сайте ↗</a></header>'''+''.join(rows)+'</main></html>'
(folder/'compare.html').write_text(board)
page=Path('../landing/Terminal.html').read_text()
page=re.sub(r'<i></i>Terminal',options[0][1],page).replace('/// Terminal','ALBER').replace('Terminal','ALBER')
page=page.replace('<body id="top">','''<body id="top"><style>
.logo svg{margin:0;width:136px;display:block}
#choices{display:flex;justify-content:center;align-items:center;background:#f4f4f5;padding:10px;gap:6px;font-size:13px}
#choices button{height:34px;padding:0 14px;font-size:14px;background:white;color:#131417;border:0;border-radius:9px}
#choices button[aria-pressed=true]{background:#131417;color:white}
@media(max-width:650px){.logo svg{width:105px}#choices{font-size:12px}#choices button{padding:0 9px}}
</style><div id="choices"><a href="compare.html">← Варианты　</a></div>''')
page=page.replace('</body>', '''<script>
const panel=document.querySelector('#choices')
for(const [name,art] of OPTIONS){
 const b=document.createElement('button')
 b.textContent=name
 b.onclick=()=>{document.querySelectorAll('a.logo').forEach(a=>a.innerHTML=art);panel.querySelectorAll('button').forEach(btn=>btn.setAttribute('aria-pressed',btn===b))}
 panel.appendChild(b)
}
panel.querySelector('button').click()
</script></body>'''.replace('OPTIONS',json.dumps(options,ensure_ascii=False)))
(folder/'preview.html').write_text(page)
