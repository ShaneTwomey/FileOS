"""Regenerate the FileOS icon. Optional build-time dependency: Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw
size = 512
image = Image.new("RGBA", (size, size))
d = ImageDraw.Draw(image)
d.rounded_rectangle((18,18,494,494), radius=110, fill="#303044")
for top, color in [(256,"#8581c0"),(203,"#a59cde"),(149,"#d4c8ff")]:
    d.polygon([(94,top+48),(256,top-34),(418,top+48),(256,top+132)], fill=color)
    d.line([(94,top+48),(256,top+132),(418,top+48)], fill="#403e5c", width=10, joint="curve")
here = Path(__file__).resolve().parent
image.save(here/"icon.ico", sizes=[(n,n) for n in (16,24,32,48,64,128,256)])
image.resize((80,80),Image.Resampling.LANCZOS).save(here.parent/"renderer"/"mark.png")
