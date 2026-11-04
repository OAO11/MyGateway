"""Build branding from the user-supplied raster. Requires Python 3 + Pillow.

The paths below ONLY mask the original pixels; they do not redraw the logo.
Tiny glyphs omit the white tile and use a contrast floor for the pale fold.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import colorsys
import hashlib
import json
import struct
import sys

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / 'assets'
SOURCE = ROOT / 'design/branding/logo-source.png'
SIZES = (16, 20, 24, 28, 32, 40, 48, 64, 96, 128, 256)
TRAY_SIZES = (16, 20, 24, 28, 32, 40, 48, 64)
LANCZOS = Image.Resampling.LANCZOS


def silhouette(commands):
    points = []
    current = (0, 0)
    for command in commands:
        if command[0] in ('M', 'L'):
            current = command[1:]
            points.append(current)
        else:
            x0, y0 = current
            x1, y1, x2, y2, x3, y3 = command[1:]
            for i in range(1, 65):
                t = i / 64
                q = 1 - t
                points.append((q**3*x0 + 3*q*q*t*x1 + 3*q*t*t*x2 + t**3*x3,
                               q**3*y0 + 3*q*q*t*y1 + 3*q*t*t*y2 + t**3*y3))
            current = (x3, y3)
    return [(round(x * 2), round(y * 2)) for x, y in points]


source = Image.open(SOURCE).convert('RGB')
if source.size != (1254, 1254):
    raise ValueError('Mask is calibrated to the supplied 1254 x 1254 reference')
mask = Image.new('L', (2508, 2508))
draw = ImageDraw.Draw(mask)
# Outside G, its open counter and its return stroke form one continuous outline.
draw.polygon(silhouette([
    ('M', 578, 257), ('L', 785, 257),
    ('C', 905, 257, 969, 319, 969, 414), ('L', 969, 451), ('L', 616, 450),
    ('C', 529, 450, 458, 516, 458, 601), ('C', 458, 685, 527, 752, 616, 752),
    ('L', 680, 752), ('L', 680, 699), ('C', 680, 635, 731, 583, 794, 583),
    ('L', 954, 583), ('C', 967, 583, 977, 592, 977, 605), ('L', 977, 792),
    ('C', 977, 894, 903, 959, 794, 959), ('L', 586, 959),
    ('C', 414, 959, 275, 853, 275, 677), ('L', 275, 551),
    ('C', 275, 389, 410, 257, 578, 257),
]), fill=255)
draw.polygon(silhouette([
    ('M', 627, 523), ('C', 633, 523, 633, 537, 641, 553),
    ('C', 654, 575, 673, 588, 701, 597), ('C', 707, 599, 707, 605, 701, 607),
    ('C', 661, 623, 643, 646, 633, 674), ('C', 631, 684, 623, 684, 621, 674),
    ('C', 608, 640, 591, 621, 554, 607), ('C', 548, 605, 548, 599, 554, 597),
    ('C', 592, 583, 610, 560, 621, 530), ('C', 623, 523, 624, 523, 627, 523),
]), fill=255)
mark = source.convert('RGBA')
mark.putalpha(mask.resize(source.size, LANCZOS))
mark = mark.crop((271, 253, 981, 963))
# Keep the reference tile but remove its external white canvas and soft shadow.
tile = source.crop((99, 99, 1155, 1155)).convert('RGBA')
tile_mask = Image.new('L', (2112, 2112))
ImageDraw.Draw(tile_mask).rounded_rectangle((0, 0, 2111, 2111), radius=460, fill=255)
tile.putalpha(tile_mask.resize(tile.size, LANCZOS))


def glyph(size):
    padding = 1 if size <= 24 else max(2, round(size / 16))
    image = mark.resize((size - padding * 2, size - padding * 2), LANCZOS)
    pixels = []
    for r, g, b, a in image.getdata():
        if a:
            h, light, sat = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
            # Preserve the source hue and fold shading; pale facets need contrast
            # on both white and dark Windows taskbars at native 16-32px sizes.
            r, g, b = (round(c * 255) for c in colorsys.hls_to_rgb(
                h, min(light, .69 if size <= 32 else .78), max(sat, .66)))
        pixels.append((r, g, b, a))
    image.putdata(pixels)
    canvas = Image.new('RGBA', (size, size))
    canvas.alpha_composite(image, (padding, padding))
    return canvas


def app_icon(size):
    if size <= 40:
        return glyph(size)
    padding = max(1, round(size / 64))
    image = tile.resize((size - padding * 2, size - padding * 2), LANCZOS)
    canvas = Image.new('RGBA', (size, size))
    canvas.alpha_composite(image, (padding, padding))
    return canvas


def write_ico(destination, frames):
    # Uncompressed DIB at small sizes supports Windows shell icon resources;
    # 256px uses the standard PNG payload. Every frame is generated separately.
    from io import BytesIO
    entries, payloads = [], []
    offset = 6 + 16 * len(frames)
    for size, image in frames.items():
        if size == 256:
            stream = BytesIO()
            image.save(stream, format='PNG')
            payload = stream.getvalue()
        else:
            stride = ((size + 31) // 32) * 4
            and_mask = bytearray(stride * size)
            for y in range(size):
                for x in range(size):
                    if image.getpixel((x, size - 1 - y))[3] == 0:
                        and_mask[y * stride + x // 8] |= 0x80 >> (x % 8)
            bitmap = image.transpose(Image.Transpose.FLIP_TOP_BOTTOM).tobytes('raw', 'BGRA')
            payload = struct.pack('<IiiHHIIiiII', 40, size, size * 2, 1, 32,
                                  0, len(bitmap), 0, 0, 0, 0) + bitmap + and_mask
        entries.append(struct.pack('<BBBBHHII', size % 256, size % 256, 0, 0, 1, 32, len(payload), offset))
        payloads.append(payload)
        offset += len(payload)
    destination.write_bytes(struct.pack('<HHH', 0, 1, len(frames)) + b''.join(entries + payloads))


ASSETS.mkdir(exist_ok=True)
app_frames = {size: app_icon(size) for size in SIZES}
tray_frames = {size: glyph(size) for size in TRAY_SIZES}
tile.resize((512, 512), LANCZOS).save(ASSETS / 'logo.png', optimize=True)
app_frames[256].save(ASSETS / 'icon.png', optimize=True)
write_ico(ASSETS / 'icon.ico', app_frames)
write_ico(ASSETS / 'tray.ico', tray_frames)
for size in (16, 20, 24, 28, 32, 40, 48, 64):
    tray_frames[size].save(ASSETS / f'mark-{size}.png', optimize=True)
manifest = {
    'source': 'design/branding/logo-source.png',
    'sourceSha256': hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
    'appSizes': list(SIZES), 'traySizes': list(TRAY_SIZES),
    'assets': {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in
               [ASSETS / n for n in ('logo.png', 'icon.png', 'icon.ico', 'tray.ico')] +
               [ASSETS / f'mark-{s}.png' for s in TRAY_SIZES]},
}
(ASSETS / 'branding.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
if '--preview' in sys.argv:
    preview = Image.new('RGB', (1160, 690), '#edf1f8')
    pen = ImageDraw.Draw(preview)
    font = ImageFont.truetype('C:/Windows/Fonts/segoeui.ttf', 17)
    small = ImageFont.truetype('C:/Windows/Fonts/segoeui.ttf', 14)
    preview.paste(source.resize((240, 240), LANCZOS), (28, 42))
    preview.paste(tile.resize((210, 210), LANCZOS), (325, 53), tile.resize((210, 210), LANCZOS))
    pen.text((28, 12), 'Supplied reference', fill='#253452', font=font)
    pen.text((325, 12), 'Application logo', fill='#253452', font=font)
    pen.text((606, 12), 'Windows native icon sizes', fill='#253452', font=font)
    for x, size in zip((610, 684, 758, 844, 944, 1050), (16, 24, 32, 48, 64, 96)):
        preview.paste(app_frames[size], (x, 78), app_frames[size])
        pen.text((x, 190), str(size), fill='#253452', font=small)
    for row, (color, text) in enumerate((('#ffffff', '#334155'), ('#20242c', '#e2e8f0'))):
        y = 309 + row * 184
        pen.rounded_rectangle((20, y, 1140, y + 166), radius=14, fill=color)
        pen.text((38, y + 12), 'Tray: native pixels / 2x nearest-neighbor inspection', fill=text, font=font)
        for col, size in enumerate((16, 20, 24, 32, 40, 48)):
            x = 44 + col * 180
            icon = tray_frames[size]
            preview.paste(icon, (x, y + 52), icon)
            zoom = icon.resize((size * 2, size * 2), Image.Resampling.NEAREST)
            preview.paste(zoom, (x + 60, y + 46), zoom)
            pen.text((x, y + 136), f'{size} px / 2x', fill=text, font=small)
    out = ROOT / '.test-artifacts/branding-20261104'
    out.mkdir(parents=True, exist_ok=True)
    preview.save(out / 'logo-preview.png')
print(json.dumps(manifest, indent=2))
