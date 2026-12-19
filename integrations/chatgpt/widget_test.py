"""Run with Python Playwright and Chromium, optionally set CHROMIUM."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

html = (Path(__file__).resolve().parents[2] / 'server/internal/garagemcp/garage.html').read_text()
car = dict(name="BMW 320Li", spec="G28 · 2022", odometerKm=50000, odometerUpdatedAt="2026-12-01")
task = dict(title="Замена масла", status="due_soon", dueDate="2027-01-12", dueOdometerKm=50500)
plan = dict(items=[task], hasMore=False)
summary = dict(totalKopecks="9007199254740993", month="2026-12", period="month", entryCount=2,
               byCategory=[dict(category="fuel",totalKopecks="310055"),dict(category="service",totalKopecks="350000")])
fixtures = [
    (car, "BMW 320Li"),
    (dict(items=[dict(title="Замена фильтра",doneDate="2026-10-12",comment="<img src=x onerror=alert()>")]),"Замена фильтра"),
    (summary, "409,93"),
    (dict(**plan,odometerKm=50000), "Предстоящие ТО"),
    (dict(items=[dict(chassis="G28",model="320Li",engine="B48",market="Китай")]),"Справочник BMW"),
    (dict(**car,maintenance=plan,openIssues=dict(items=[])),"Перед визитом"),
    (dict(current=dict(totalKopecks="12345", **{"from":"2026-12-01","to":"2026-12-13"}),deltaKopecks="-345",months=[dict(month="2026-12",totalKopecks="12345")],byCategory=[]),"123,45"),
    (dict(items=[]),"Нет совпадений"),
]
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM"),args=['--no-sandbox'])
    errors = []
    page = browser.new_page()
    page.on("pageerror",lambda e: errors.append(str(e)))
    page.set_content("""<style>body{margin:0}iframe{width:100%;border:none;height:800px}</style>
    <iframe sandbox="allow-scripts"></iframe><script>
    const frame=document.querySelector('iframe');
    function send(v){frame.contentWindow.postMessage({jsonrpc:'2.0',...v},'*')}
    window.onmessage=e=>{
      if(e.data.method==='ui/initialize')send({id:e.data.id,result:{hostContext:{theme:'light'}}});
      if(e.data.method==='ui/notifications/initialized')window.ready=true;
    }</script>""")
    page.evaluate('s=>{frame.srcdoc=s}',html)
    page.wait_for_function('window.ready===true',timeout=5000)
    app = page.frames[1]
    for width,theme in [(320,'light'),(390,'dark'),(960,'light')]:
        page.set_viewport_size(dict(width=width,height=820))
        page.evaluate("theme=>send({method:'ui/notifications/host-context-changed',params:{theme}})",theme)
        for i,(d,expected) in enumerate(fixtures):
            page.evaluate("structuredContent=>send({method:'ui/notifications/tool-result',params:{structuredContent}})",d)
            app.get_by_text(expected,exact=False).first.wait_for(timeout=2000)
            for btn in app.locator('button,summary').all():
                btn.click(timeout=1000)
            assert app.locator('img').count()==0
            assert app.evaluate('document.documentElement.scrollWidth<=innerWidth')
            assert app.evaluate('document.documentElement.style.colorScheme')==theme
    assert not errors,errors
    print('24 renders passed')
