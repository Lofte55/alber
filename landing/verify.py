from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree
from html.parser import HTMLParser
import json, os, re
os.chdir(Path(__file__).parent)

class Page(HTMLParser):
    def __init__(self,html):
        super().__init__()
        self.ids=set()
        self.links=[]
        self.meta={}
        self.headings=0
        self.feed(html)
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if 'id' in a:
            assert a['id'] not in self.ids, a['id']
            self.ids.add(a['id'])
        if tag=='h1': self.headings+=1
        if tag=='meta':self.meta[a.get('name')]=a.get('content')
        if tag in ('a','link','script') and a.get('rel')!='canonical':
            url=a.get('href') or a.get('src')
            if url:self.links.append(url)

with ZipFile('ALBER-site.zip') as z:
    pages={}
    titles=set()
    descriptions=set()
    for name in z.namelist():
        if not name.endswith('.html'):continue
        html=z.read(name).decode()
        page=pages[name]=Page(html)
        assert page.headings==1,name
        titles.add(re.search('<title>(.*?)</title>',html)[1])
        descriptions.add(page.meta['description'])
        json.loads(re.search('ld\\+json">(.*?)</script>',html)[1])
        assert 'noindex' not in html
    assert len(titles)==len(descriptions)==len(pages)==9
    for name,page in pages.items():
        for link in page.links:
            if link.startswith('/'):continue  # маршруты кабинета (/login) обслуживает веб-приложение
            target,_,anchor=link.partition('#')
            assert (target or name) in z.namelist(),link
            if anchor:assert anchor in pages[target or name].ids,(name,link)
    if 'sitemap.xml' in z.namelist():
        assert len(ElementTree.fromstring(z.read('sitemap.xml')))==len(pages)
    print('OK:',len(pages),'pages,',sum(len(p.links) for p in pages.values()),'links and assets')
