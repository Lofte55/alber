from pathlib import Path
from base64 import b64encode
from html import escape
from urllib.parse import urlsplit
from zipfile import ZipFile, ZIP_DEFLATED
import os, re, json
from articles import posts

os.chdir(Path(__file__).parent)
origin=os.getenv('SITE_URL','').rstrip('/')
if origin:
    parsed=urlsplit(origin)
    if parsed.scheme!='https' or not parsed.hostname or parsed.path or parsed.query or parsed.fragment or parsed.username:
        raise ValueError('SITE_URL must be a public HTTPS origin')
read=lambda file:Path(file).read_text()
roles=read('roles.html')
icons=re.findall('<svg.*?</svg>',roles,re.S)
brand=read('alber.svg')
logo=f'<a class="logo" href="index.html" aria-label="ALBER — главная">{brand}</a>' 
demo='<button class="demo">Открыть демо <span>↗</span></button>'
# Вход в кабинет предприятия (ТЗ AUTH-01): маршрут веб-приложения на том же домене
login='<a class="btn login" href="/login">Войти</a>'
sections={'about':'О компании','blog':'Блог','news':'Новости'}
links=''.join(f'<a href="{k}.html">{v}</a>' for k,v in sections.items())
header=f'''<header>{logo}<nav aria-label="Основная навигация"><a href="index.html#features">Возможности</a><a href="index.html#steps">Как работает</a>{links}</nav><div class="head-actions">{login}{demo}</div><button id="menu" aria-label="Меню" aria-expanded="false">☰</button></header>'''
footer=f'''<section class="end"><div><h2>Проведите партию<br><em>от приёмки до выдачи</em></h2>
<p>Четыре шага на учебных данных. Без регистрации.</p>{demo}</div>
<div class="illustration">{icons[0]}</div></section>
</main><footer><div>{logo}<p>Учёт грузов на СВХ и железнодорожных тупиках Казахстана</p></div>
<div><b>Платформа</b><a href="index.html#features">Возможности</a><a href="index.html#benefits">Преимущества</a><a href="index.html#steps">Как работает</a></div>
<div><b>Команда</b><a href="index.html#roles">Для кого</a><a href="index.html#faq">Частые вопросы</a><button class="demo">Открыть демо ↗</button></div>
<div><b>ALBER</b>{links}</div>
<div class="bottom">© 2026 ALBER<a href="#top">Наверх ↑</a></div></footer>'''
def cards(items):
    out=''
    for kind,slug,title,desc,icon,_ in items:
        label=['СВХ','Расчёты','Ж/д тупик'][icon] if kind=='blog' else '15 декабря 2026'
        out+=f'<a class="tile" href="{slug}.html"><div class="illustration">{icons[icon]}</div><div class="topic">{label} <span>↗</span></div><h3>{title}</h3><p>{desc}</p></a>'
    return '<div class="tiles">'+out+'</div>'

pages={}
reading='<section class="reading"><h2>Практика <em>терминала</em></h2>'+cards(posts[:3])+'<a class="more" href="blog.html">Перейти в блог →</a></section>'
home=read('home.tpl').replace('{{roles}}',roles).replace('{{benefits}}',read('benefits.tpl')).replace('{{reading}}',reading)
pages['index']=('Управление СВХ и железнодорожным тупиком в Казахстане — ALBER','Учёт грузовых партий, размещение на СВХ, бронирование путей и контроль оплат. Попробуйте сценарий приёмки и выдачи груза в демо ALBER.',home,'WebPage')
pages['about']=('О компании ALBER — сервис учёта для грузовых терминалов','Почему команда ALBER выбрала учёт по партиям для СВХ и железнодорожных тупиков Казахстана и что можно проверить в открытом демо.',read('about.tpl').replace('{{warehouse}}',icons[0]),'AboutPage')
for key,desc in [('blog','Практические материалы об учёте грузов на СВХ, загрузке железнодорожных путей и расчётах с клиентами.'),('news','Новости разработки ALBER, изменения в кабинете предприятия и новые сценарии демонстрации сервиса.')]:
    heading=sections[key]
    group=[p for p in posts if p[0]==key]
    pages[key]=(heading+' ALBER — СВХ и железнодорожные тупики',desc,f'<section class="intro"><h1>{heading} <em>ALBER</em></h1><p>{desc}</p>{cards(group)}</section>','CollectionPage')
    for kind,slug,title,summary,icon,body in group:
        other=group[(group.index((kind,slug,title,summary,icon,body))+1)%len(group)]
        content=f'''<article class="post"><a class="more" href="{key}.html">← {heading} ALBER</a>
<h1>{title}</h1><time datetime="2026-12-15">15 декабря 2026</time><p>{summary}</p>
<div class="illustration">{icons[icon]}</div>'''
        for sub,para in body:
            content+=f'<h2>{sub}</h2><p>{para}</p>'
        content+=f'<aside>Читайте также<a href="{other[1]}.html">{other[2]} →</a></aside></article>'
        pages[slug]=(title+' | ALBER',summary,content,'BlogPosting' if key=='blog' else 'NewsArticle')

assets=['app.js','style.css','scene.js','favicon.svg','alber.svg',*map(str,Path('fonts').glob('*'))]
styles='<link rel="stylesheet" href="fonts/manrope.css"><link rel="stylesheet" href="style.css">'
urls=[]
for slug,(title,desc,body,typ) in pages.items():
    filename=slug+'.html'
    url=origin+'/'+('' if slug=='index' else filename)
    ispost=typ in ('BlogPosting','NewsArticle')
    data={'@context':'https://schema.org','@type':typ,'inLanguage':'ru','name':title,'description':desc}
    if ispost:
        data.update(headline=title.split(' | ')[0],datePublished='2026-12-15',author={'@type':'Organization','name':'ALBER'})
    meta=''
    if origin:
        data['url']=url
        urls.append(url)
        meta=f'<link rel="canonical" href="{escape(url)}"><meta property="og:url" content="{escape(url)}">'
    html=f'''<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(title)}</title><meta name="description" content="{escape(desc)}">{meta}
<meta property="og:site_name" content="ALBER"><meta property="og:locale" content="ru_KZ">
<meta property="og:title" content="{escape(title)}"><meta property="og:description" content="{escape(desc)}">
<meta property="og:type" content="{'article' if ispost else 'website'}"><link rel="icon" href="favicon.svg">
<script type="application/ld+json">{json.dumps(data,ensure_ascii=False)}</script>
{styles}</head><body id="top">{header}<main>{body}{footer}{read('demo.tpl')}
{'<script src="scene.js"></script>' if slug=='index' else ''}<script src="app.js"></script></body></html>'''
    if slug=='index':
        html=html.replace('href="index.html#','href="#').replace('href="index.html"','href="#top"')
        standalone=html.replace('<head>','<head><meta name="robots" content="noindex">')
        css=read('fonts/manrope.css')+read('style.css')
        for f in Path('fonts').glob('*.woff2'):
            css=css.replace(f.name,'data:font/woff2;base64,'+b64encode(f.read_bytes()).decode())
        standalone=standalone.replace(styles,'<style>'+css+'</style>')
        for js in ['scene.js','app.js']:
            standalone=standalone.replace(f'<script src="{js}"></script>','<script>'+read(js)+'</script>')
        favicon=b64encode(Path('favicon.svg').read_bytes()).decode()
        standalone=standalone.replace('href="favicon.svg"',f'href="data:image/svg+xml;base64,{favicon}"')
        Path('ALBER.html').write_text(standalone)
    Path(filename).write_text(html)
    assets.append(filename)
robots='User-agent: *\nAllow: /\n'
with ZipFile('ALBER-site.zip','w',ZIP_DEFLATED) as archive:
    for asset in assets:
        archive.write(asset)
    if origin:
        robots+='Sitemap: '+origin+'/sitemap.xml\n'
        archive.writestr('sitemap.xml','<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+''.join('<url><loc>'+escape(u)+'</loc></url>' for u in urls)+'</urlset>')
    archive.writestr('robots.txt',robots)
