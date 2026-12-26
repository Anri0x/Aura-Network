from PIL import Image, ImageDraw, ImageFilter, ImageEnhance
import numpy as np

W, H = 6144, 4096
root = '/home/ainsplx/Documents/AURA/generated'

def cover_crop(im, size):
    im = im.convert('RGB')
    scale = max(size[0] / im.width, size[1] / im.height)
    im = im.resize((round(im.width*scale), round(im.height*scale)), Image.Resampling.LANCZOS)
    left = (im.width-size[0])//2
    top = (im.height-size[1])//2
    return im.crop((left, top, left+size[0], top+size[1]))

# Photo-real coastal background, softened into a premium cover atmosphere.
coast = Image.open(root+'/coast.jpg')
bg = cover_crop(coast, (W, 3000))
bg = ImageEnhance.Color(bg).enhance(0.82)
bg = ImageEnhance.Contrast(bg).enhance(0.88)

# Extend the sky and lower region to make a clean 6K wallpaper composition.
canvas = Image.new('RGB', (W,H), (224,232,231))
canvas.paste(bg, (0, 450))
top = Image.new('RGB', (W, 450), (224,232,231))
top_arr = np.array(top).astype(np.float32)
for y in range(450):
    t=y/449
    top_arr[y,:,:] = (246*(1-t)+224*t, 248*(1-t)+232*t, 247*(1-t)+231*t)
canvas.paste(Image.fromarray(np.uint8(top_arr)), (0,0))

# Vineyard foreground: real vineyard photograph, feathered into the coast.
vine = Image.open(root+'/coastal-wine.webp').convert('RGB')
vine = cover_crop(vine, (W, 1900))
vine = ImageEnhance.Color(vine).enhance(0.78)
vine = ImageEnhance.Contrast(vine).enhance(0.92)
mask = Image.new('L', (W,1900), 0)
md = ImageDraw.Draw(mask)
md.polygon([(0,380),(W,450),(W,1900),(0,1900)], fill=235)
mask = mask.filter(ImageFilter.GaussianBlur(100))
canvas.paste(vine, (0,2196), mask)

# A subtle road connects the mountains/valley to the vineyards.
road = Image.new('RGBA', (W,H), (0,0,0,0))
rd = ImageDraw.Draw(road)
rd.polygon([(2580,4096),(4050,4096),(3455,2460),(3240,2460)], fill=(47,53,55,210))
rd.line([(2580,4096),(3240,2460)], fill=(215,214,204,120), width=20)
rd.line([(4050,4096),(3455,2460)], fill=(215,214,204,120), width=20)
for y, half in [(3900,210),(3540,170),(3210,130),(2920,95),(2700,65)]:
    x=3310 + int((y-2460)*0.23)
    rd.line([(x-half//2,y),(x+half//2,y)], fill=(245,226,157,235), width=max(10,half//12))
road = road.filter(ImageFilter.GaussianBlur(4))
canvas = Image.alpha_composite(canvas.convert('RGBA'), road)

# Golden-hour wash, restrained so greens and blues remain natural.
wash = Image.new('RGBA',(W,H),(0,0,0,0))
wa=np.zeros((H,W,4), dtype=np.uint8)
for y in range(H):
    strength = int(34*(1-y/H)**1.5)
    wa[y,:,0]=strength; wa[y,:,1]=int(strength*0.55); wa[y,:,2]=0; wa[y,:,3]=strength
canvas = Image.alpha_composite(canvas, Image.fromarray(wa,'RGBA'))

# Build a clean, pale-glass version of the supplied wordmark: keep highlights/edges,
# suppress saturated interior illustrations.
src = Image.open('/home/ainsplx/Downloads/Gemini_Generated_Image_259107954f0d56fe.jpeg_a44d5f25_2K.jpg').convert('RGB')
src = src.resize((4200,4200), Image.Resampling.LANCZOS)
a = np.array(src).astype(np.float32)
mn=a.min(axis=2); mx=a.max(axis=2); mean=a.mean(axis=2)
diff = np.clip(255-mn, 0, 255)
sat = mx-mn
# Glass is mostly bright and low-saturation; colored illustrations are intentionally removed.
alpha = diff * 0.92
alpha *= np.where(sat<18, 1.0, 0.10)
alpha *= np.where(mean>165, 1.0, 0.16)
alpha = np.clip(alpha,0,205).astype(np.uint8)
rgba=np.zeros((4200,4200,4), dtype=np.uint8)
rgba[:,:,:3]=np.array([226,244,240], dtype=np.uint8)
rgba[:,:,3]=alpha
glass=Image.fromarray(rgba,'RGBA')

# Gentle glass shadow, then wordmark itself. The logo remains transparent and clean.
shadow=glass.getchannel('A').filter(ImageFilter.GaussianBlur(28))
sh=Image.new('RGBA',(4200,4200),(30,66,64,0)); sh.putalpha(shadow.point(lambda p:int(p*0.24)))
canvas.alpha_composite(sh,(972,430))
canvas.alpha_composite(glass,(972,430))

# Crisp but delicate outer-glass highlights keep the wordmark legible at social-media scale.
gray = Image.fromarray(np.uint8(np.clip(a.mean(axis=2),0,255)), 'L')
edge = np.array(gray.filter(ImageFilter.FIND_EDGES)).astype(np.float32)
edge *= np.where(sat<20, 1.0, 0.08)
edge *= np.where(mean>150, 1.0, 0.20)
edge = np.uint8(np.clip((edge-8)*2.0,0,95))
edge_rgba=np.zeros((4200,4200,4), dtype=np.uint8)
edge_rgba[:,:,:3]=np.array([248,255,251],dtype=np.uint8)
edge_rgba[:,:,3]=edge
canvas.alpha_composite(Image.fromarray(edge_rgba,'RGBA'),(972,430))

# Very soft specular streak to reinforce the glass without making it glossy/plastic.
spec=Image.new('RGBA',(4200,4200),(0,0,0,0)); sd=ImageDraw.Draw(spec)
sd.line([(650,1950),(3320,1620)], fill=(255,255,255,72), width=12)
spec=spec.filter(ImageFilter.GaussianBlur(22))
canvas.alpha_composite(spec,(972,430))

out = canvas.convert('RGB')
out.save(root+'/Tbilio_6K_cover.jpg', quality=95, subsampling=0)
print(root+'/Tbilio_6K_cover.jpg')
