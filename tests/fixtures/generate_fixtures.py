"""Synthetic, offline Hall Presenter import fixtures. Run with the requirements listed below.

uv run --with pillow --with reportlab --with python-pptx --with pypdf python generate_fixtures.py
System tools: ffmpeg, ffprobe, LibreOffice Impress, pdfinfo, pdftoppm.
No application tests or release-readiness claims are made by this script.
"""
from pathlib import Path
import hashlib, json, math, platform, shutil, subprocess, sys, tempfile
from PIL import Image, ImageDraw, ImageFont
from reportlab.pdfgen import canvas
from reportlab.lib.colors import HexColor
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pypdf import PdfReader

ROOT = Path(__file__).resolve().parent
GOOD = ROOT / "valid"
BAD = ROOT / "broken"
EVIDENCE = ROOT / "evidence"
for folder in (GOOD, BAD, EVIDENCE):
    folder.mkdir(parents=True, exist_ok=True)
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
LOG = []

def run(args, *, good=True):
    r = subprocess.run([str(x) for x in args], capture_output=True, text=True, timeout=120)
    LOG.append({"command": [str(x) for x in args], "exit_code": r.returncode,
                "stdout": r.stdout[-6000:], "stderr": r.stderr[-6000:]})
    if good and r.returncode:
        raise RuntimeError(f"{args[0]} failed: {r.stderr}")
    return r

def card(title, subtitle, *, w=1280, h=720, rgba=False, phase=0):
    img = Image.new("RGBA" if rgba else "RGB", (w,h), "#16372f")
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, w, 14), fill="#8eb3a1")
    d.text((64,65), "HALL PRESENTER  /  SYNTHETIC TEST MEDIA", fill="#b7d1c3",
           font=ImageFont.truetype(FONT,23))
    d.text((64,145), title, fill="#f3f4ec", font=ImageFont.truetype(FONT,54))
    d.text((64,230), subtitle, fill="#b7d1c3", font=ImageFont.truetype(FONT,28))
    for i,bar in enumerate([95,140,170,215,260]):
        x=70+i*208
        d.rectangle((x, 600-bar, x+145, 600), fill="#8eb3a1" if i != phase%5 else "#f0cf83")
    d.text((64,h-60), "16:9 • alignment, colour and legibility check", fill="#f3f4ec",
           font=ImageFont.truetype(FONT,22))
    if rgba:
        # Genuine transparent region: alpha support and background compositing.
        d.ellipse((w-185,45,w-45,185),fill=(0,0,0,0))
    return img

card("Welcome to the forum", "Doors open 09:00  |  Session begins 09:30").save(GOOD/"welcome.jpg", quality=88)
card("Transparent logo area", "Top-right circle is transparent", rgba=True).save(GOOD/"transparency.png")
card("Break until 10:30", "Return to your seat before the next session").save(GOOD/"break.webp", quality=84)
frames = [card("Please take your seats", f"Animation frame {i+1} of 5", w=1280,h=720,phase=i).resize((640,360)) for i in range(5)]
frames[0].save(GOOD/"seating-animation.gif", save_all=True, append_images=frames[1:],
               duration=400, loop=0, disposal=2)

def pdf_file(path, pages):
    c = canvas.Canvas(str(path), pagesize=(960,540), pageCompression=1, invariant=1)
    c.setTitle("Hall Presenter synthetic page-navigation fixture")
    c.setAuthor("Hall Presenter fixture generator")
    for n in range(1,pages+1):
        c.setFillColor(HexColor("#16372f")); c.rect(0,0,960,540,fill=1,stroke=0)
        c.setFillColor(HexColor("#f3f4ec"))
        c.setFont("Helvetica-Bold",34); c.drawString(50,458,"Regional forum · synthetic fixture")
        c.setFont("Helvetica",22); c.drawString(50,404,f"Page {n:03d} of {pages:03d}")
        c.setFont("Helvetica",17)
        c.drawString(50,360,["Welcome and housekeeping","Morning agenda","Capacity by region",
                                            "Questions and discussion"][((n-1)%4)])
        for j,v in enumerate([80,120,180,155,220]):
            c.setFillColor(HexColor("#8eb3a1"))
            c.rect(55+j*170,100,110,v+(n%7),fill=1,stroke=0)
        c.setFillColor(HexColor("#f3f4ec"));c.setFont("Helvetica",12)
        c.drawString(50,40,"Generated demonstration content, not event data. Check first, middle and last pages.")
        c.showPage()
    c.save()

pdf_file(GOOD/"forum-handout.pdf",6)
pdf_file(GOOD/"navigation-200-pages.pdf",200)

prs=Presentation();prs.slide_width=Inches(13.333);prs.slide_height=Inches(7.5)
for idx,title in enumerate(["Welcome to the regional forum","Today's agenda","Capacity by region","Questions and next steps"],1):
    s=prs.slides.add_slide(prs.slide_layouts[6])
    s.background.fill.solid();s.background.fill.fore_color.rgb=RGBColor.from_string("16372F")
    def text(x,y,w,h,string,size=26,color="F3F4EC"):
        box=s.shapes.add_textbox(Inches(x),Inches(y),Inches(w),Inches(h))
        tf=box.text_frame;tf.word_wrap=True
        for line_no,line in enumerate(string.split("\n")):
            p=tf.paragraphs[0] if line_no==0 else tf.add_paragraph()
            p.text=line;p.font.size=Pt(size);p.font.name="DejaVu Sans";p.font.color.rgb=RGBColor.from_string(color)
    text(.6,.5,12,.5,"HALL PRESENTER  /  SYNTHETIC TEST DECK",16,"8EB3A1")
    text(.6,1.3,12,1.2,title,36)
    if idx==3:
        for j,ht in enumerate([1.0,1.6,2.0,2.5,3.0]):
            sh=s.shapes.add_shape(1,Inches(.8+j*2.4),Inches(6-ht),Inches(1.5),Inches(ht))
            sh.fill.solid();sh.fill.fore_color.rgb=RGBColor.from_string("8EB3A1")
            sh.line.fill.background()
            text(.8+j*2.4,6.1,2,.5,chr(65+j),18)
    else:
        text(.8,3,11,2.5,[
            "Doors open 09:00\nSession begins 09:30\nPlease silence your phone",
            "09:30  Opening remarks\n10:00  Panel discussion\n10:30  Coffee break",
            "",
            "Questions from the audience\nSummary and closing remarks\nThank you for attending"
        ][idx-1],28)
    text(.6,6.9,12,.3,f"Slide {idx} of 4  |  Still-slide conversion fixture  |  No animations",13)
prs.save(GOOD/"forum-slides.pptx")
run(["libreoffice","-env:UserInstallation=file:///tmp/hall-fixture-lo","--headless","--convert-to","ppt:MS PowerPoint 97","--outdir",GOOD,GOOD/"forum-slides.pptx"])
assert (GOOD/"forum-slides.ppt").stat().st_size>0

# Quiet stereo tone with fades, deliberately short. Do not use at event volume.
run(["ffmpeg","-hide_banner","-loglevel","error","-y","-f","lavfi","-i","sine=frequency=440:sample_rate=44100:duration=4",
     "-af","volume=0.07,afade=t=in:d=0.2,afade=t=out:st=3.6:d=0.4","-ac","2","-c:a","pcm_s16le",GOOD/"quiet-tone.wav"])
run(["ffmpeg","-hide_banner","-loglevel","error","-y","-i",GOOD/"quiet-tone.wav","-c:a","libmp3lame","-b:a","96k",GOOD/"quiet-tone.mp3"])
run(["ffmpeg","-hide_banner","-loglevel","error","-y","-loop","1","-i",GOOD/"welcome.jpg",
     "-f","lavfi","-i","sine=frequency=660:sample_rate=48000:duration=6","-t","6",
     "-vf","scale=640:360,drawbox=x=mod(t*90\\,640):y=330:w=50:h=12:color=white:t=fill",
     "-af","volume=0.05,afade=t=in:d=0.2,afade=t=out:st=5.5:d=0.5","-r","24",
     "-c:v","libx264","-preset","fast","-pix_fmt","yuv420p","-c:a","aac","-b:a","64k","-movflags","+faststart",GOOD/"welcome-motion.mp4"])
run(["ffmpeg","-hide_banner","-loglevel","error","-y","-i",GOOD/"welcome-motion.mp4",
     "-c:v","libvpx-vp9","-b:v","180k","-deadline","realtime","-cpu-used","6",
     "-c:a","libopus","-b:a","48k",GOOD/"welcome-motion.webm"])

extensions=["jpg","png","webp","gif","pdf","pptx","ppt","mp4","webm","mp3","wav"]
for ext in extensions:
    (BAD/f"invalid-container.{ext}").write_bytes(
        f"HALL PRESENTER NEGATIVE FIXTURE\nNot a valid {ext.upper()} container.\n".encode())

entries=[]
for path in sorted(GOOD.iterdir()):
    ext=path.suffix[1:];meta={};checks=[]
    if ext in ("jpg","png","webp","gif"):
        with Image.open(path) as im:
            meta={"width":im.width,"height":im.height,"frames":getattr(im,"n_frames",1),"mode":im.mode}
            for frame in range(getattr(im,"n_frames",1)):
                im.seek(frame);im.load()
        checks=["Pillow decoded every frame"]
    elif ext=="pdf":
        count=len(PdfReader(path).pages)
        assert count==(200 if "200" in path.name else 6)
        meta={"pages":count}
        run(["pdfinfo",path])
        for pg in [1,count]:
            prefix=EVIDENCE/f"{path.stem}-page-{pg}"
            run(["pdftoppm","-f",pg,"-l",pg,"-scale-to","960","-singlefile","-png",path,prefix])
        checks=["pypdf page count","pdfinfo","Poppler rendered first and last pages"]
    elif ext in ("ppt","pptx"):
        assert len(Presentation(path).slides)==4 if ext=="pptx" else True
        with tempfile.TemporaryDirectory() as td:
            run(["libreoffice","-env:UserInstallation=file:///tmp/hall-fixture-lo","--headless","--convert-to","pdf","--outdir",td,path])
            rendered=Path(td)/(path.stem+".pdf");count=len(PdfReader(rendered).pages);assert count==4
            run(["pdftoppm","-f","3","-l","3","-scale-to","960","-singlefile","-png",rendered,EVIDENCE/f"{ext}-converted-slide-3"])
        meta={"slides":count};checks=["LibreOffice exported PDF with 4 pages","Poppler rendered converted slide 3"]
    else:
        probe=json.loads(run(["ffprobe","-v","error","-show_streams","-show_format","-of","json",path]).stdout)
        meta={"duration_seconds":float(probe["format"]["duration"]),
              "streams":[{k:s[k] for k in ("codec_type","codec_name","width","height","sample_rate","channels") if k in s} for s in probe["streams"]]}
        assert 3.9<=meta["duration_seconds"]<=6.2
        run(["ffmpeg","-v","error","-xerror","-i",path,"-f","null","-"])
        checks=["ffprobe stream metadata","ffmpeg full-stream decode"]
    entries.append({"path":str(path.relative_to(ROOT)),"extension":ext,"valid":True,
                    "bytes":path.stat().st_size,"sha256":hashlib.sha256(path.read_bytes()).hexdigest(),
                    "metadata":meta,"validation":checks,
                    "expected_application_behavior":"Import without changing the original; preview before Show."})

for path in sorted(BAD.iterdir()):
    ext=path.suffix[1:];rejected=False
    if ext in ("jpg","png","webp","gif"):
        try:
            with Image.open(path) as im:im.load()
        except Exception:rejected=True
    elif ext=="pdf":
        r=run(["pdfinfo",path],good=False);rejected=r.returncode!=0
    elif ext in ("ppt","pptx"):
        # LO can heuristically import text as an office document; force the
        # intended binary container validator for these intentionally invalid files.
        if ext=="ppt":
            rejected=not path.read_bytes().startswith(bytes.fromhex("D0CF11E0A1B11AE1"))
        else:
            import zipfile
            rejected=not zipfile.is_zipfile(path)
    else:
        rejected=run(["ffprobe","-v","error",path],good=False).returncode!=0
    assert rejected,path
    entries.append({"path":str(path.relative_to(ROOT)),"extension":ext,"valid":False,
        "bytes":path.stat().st_size,"sha256":hashlib.sha256(path.read_bytes()).hexdigest(),
        "validation":["Rejected by format decoder/container signature check"],
        "expected_application_behavior":"Reject or warn on operator screen only; keep current hall content unchanged."})

versions={name:run(cmd).stdout.strip().splitlines()[0] for name,cmd in {
    "libreoffice":["libreoffice","--version"],"ffmpeg":["ffmpeg","-version"],"python":[sys.executable,"--version"]}.items()}
manifest={"schema_version":1,"description":"Small original synthetic offline fixtures, not an application acceptance test.",
    "format_extensions":extensions,"valid_file_count":sum(e["valid"] for e in entries),
    "broken_file_count":sum(not e["valid"] for e in entries),
    "tools":versions,"fixtures":entries,
    "limits":["No Hall Presenter application was run by this generator.",
              "ffmpeg decode does not establish WebKit/GStreamer codec availability.",
              "LibreOffice page count does not establish exact PowerPoint rendering.",
              "No 4-hour soak, unplug/reconnect, latency, performance or release-completeness result is implied."]}
(ROOT/"fixture-manifest.json").write_text(json.dumps(manifest,indent=2)+"\n")
(EVIDENCE/"generation-validation.json").write_text(json.dumps({"result":"all fixture assertions completed","commands":LOG},indent=2)+"\n")
print(json.dumps({k:manifest[k] for k in ("valid_file_count","broken_file_count","tools")},indent=2))
print("Total fixture bytes:",sum(e["bytes"] for e in entries))
