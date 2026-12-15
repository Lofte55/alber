from pathlib import Path
import json,re
exec(Path('create.py').read_text().split("cards=''")[0])
folder=Path('shortlist')
folder.mkdir(exist_ok=True)
rail=data[3][2]
pair=data[9][2]
a=move(rail,0,-9*60/82,60/82)
rows=[]
options=[]
for slug,num,name,desc,letter,middle,sign in [
 ('04A','04А','Рельсы вместо A','Один знак в начале слова. Для иконки остаётся только первая буква.',a,'',rail),
 ('10','10','Передача','Два встречных штриха разделяют AL и BER. Для иконки берём эту пару.',word('A')[0],move(pair,0,-11,0.82),pair),
 ('04-10','04 + 10','Два акцента','Рельсы открывают слово, стрелки показывают передачу между AL и BER.',a,move(pair,0,-6,0.72),rail)]:
    x=76 if letter==a else 68
    l=word('L')[0]
    left=letter+move(l,x)
    cursor=x+45
    if middle:
        left+=move(middle,cursor+3)
        cursor+=87 if slug=='10' else 76
    ber,w=word('BER',gap=5)
    logo=svg(move(left+move(ber,cursor+5),3,3),cursor+w+11,66,name)
    symbol=svg(sign,100,100,name)
    options.append([num,logo])
    for key,art in [('word',logo),('icon',symbol)]:
        for variant,v in [('color',art),('mono',mono(art)),('reverse',art.replace(ink,'#ffffff'))]:
            (folder/f'ALBER-{slug}-{key}-{variant}.svg').write_text(v)
    rows.append(f'<article><div class="copy"><b>{num}</b><h2>{name}</h2><p>{desc}</p></div><div class="big">{logo}</div><aside><div>{symbol.replace(ink,"#ffffff")}</div><div>{mono(symbol)}</div></aside></article>')
board='''<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ALBER — 04 и 10</title>
<style>*{box-sizing:border-box}body{font:18px Arial;margin:0;background:#f4f4f5;color:#131417;padding:40px}main{max-width:1440px;margin:auto}header,article,aside{display:flex;align-items:center;justify-content:space-between}header{padding:0 6px 14px}h1{font-size:32px;letter-spacing:-1.4px;margin:0}a{color:inherit;font-weight:bold;text-decoration:none}article{background:white;border-radius:26px;margin-top:16px;padding:35px 42px;gap:5%;min-height:244px}.copy{width:24%}b{color:#bc4200}h2{letter-spacing:-1px;font-size:25px;margin:10px 0}p{color:#616168;font-size:17px;line-height:1.4;margin:0}.big{flex:1}svg{width:100%;display:block}aside{gap:16px}aside div{background:#141518;border-radius:22px;width:84px;padding:11px}aside div+div{width:44px;padding:6px;background:#f4f4f5;border-radius:12px}
@media(max-width:900px){body{padding:16px}article{flex-direction:column;align-items:start;padding:24px;gap:28px}.copy,.big{width:100%}h1{font-size:23px}a{font-size:14px}aside div{width:60px;border-radius:16px}aside{align-self:center}}
</style><main><header><h1>ALBER / 04 + 10</h1><a href="preview.html">Сравнить на сайте ↗</a></header>'''+''.join(rows)+'</main></html>'
(folder/'compare.html').write_text(board)
page=Path('../landing/Terminal.html').read_text()
page=re.sub(r'<i></i>Terminal',options[0][1],page).replace('/// Terminal','ALBER').replace('Terminal','ALBER')
page=page.replace('<body id="top">','''<body id="top"><style>
.logo svg{margin:0;width:136px;display:block}
#choices{display:flex;justify-content:center;align-items:center;background:#f4f4f5;padding:10px;gap:6px;font-size:13px}
#choices button{height:34px;padding:0 14px;font-size:14px;background:white;color:#131417;border:0;border-radius:9px}
#choices button[aria-pressed=true]{background:#131417;color:white}
@media(max-width:650px){.logo svg{width:105px}#choices{font-size:12px}#choices button{padding:0 10px}}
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
