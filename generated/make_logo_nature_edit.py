from PIL import Image, ImageFilter, ImageEnhance
import numpy as np

root='/home/ainsplx/Documents/AURA/generated'
src_path='/home/ainsplx/Downloads/Gemini_Generated_Image_259107954f0d56fe.jpeg_a44d5f25_2K.jpg'

# Keep the original logo and background intact; only replace the colored interior artwork.
orig=Image.open(src_path).convert('RGB')
orig=orig.resize((6144,6144),Image.Resampling.LANCZOS)
a=np.array(orig).astype(np.float32)
mx=a.max(axis=2); mn=a.min(axis=2); mean=a.mean(axis=2); sat=mx-mn

# Colored/dark miniature scenes inside the glass. Dilate slightly to cover their edges,
# then feather so the replacement sits naturally beneath the original glass highlights.
raw=((sat>11) & (mean<250)).astype(np.uint8)*255
mask=Image.fromarray(raw,'L').filter(ImageFilter.MaxFilter(31)).filter(ImageFilter.GaussianBlur(10))
mask_arr=np.array(mask).astype(np.float32)
# Do not touch the pale outer page or the glass outline: confine to the original art zones.
mask_arr=np.clip((mask_arr-18)*1.28,0,205).astype(np.uint8)
mask=Image.fromarray(mask_arr,'L')

# Real-photo nature strip: mountains/road/vineyards/coast, used only inside the letters.
coast=Image.open(root+'/coast.jpg').convert('RGB')
vine=Image.open(root+'/coastal-wine.webp').convert('RGB')
W=H=6144
def crop(im,size):
    sc=max(size[0]/im.width,size[1]/im.height)
    im=im.resize((round(im.width*sc),round(im.height*sc)),Image.Resampling.LANCZOS)
    return im.crop(((im.width-size[0])//2,(im.height-size[1])//2,(im.width+size[0])//2,(im.height+size[1])//2))
photo=crop(coast,(W,H))
# Blend a vineyard band into the lower half, while keeping the coast and distant hills.
v=crop(vine,(W,2500))
vm=Image.new('L',(W,2500),0)
va=np.zeros((2500,W),dtype=np.uint8)
for y in range(2500):
    va[y,:]=min(220,max(0,int(220*(y/2500))))
photo_rgba=photo.convert('RGBA')
photo_rgba.alpha_composite(v.convert('RGBA'),(0,3600))
photo=photo_rgba.convert('RGB')
photo=ImageEnhance.Color(photo).enhance(0.92)
photo=ImageEnhance.Contrast(photo).enhance(0.9)

# Composite only into the former illustration areas, leaving the original glass over it.
out=orig.copy().convert('RGBA')
out.paste(photo.convert('RGBA'),(0,0),mask)

# Rebuild only the pale glass highlights/edges over the new nature, without restoring
# any pixels from the old miniature illustrations.
gray = Image.fromarray(np.uint8(np.clip(a.mean(axis=2),0,255)), 'L')
edge = np.array(gray.filter(ImageFilter.FIND_EDGES)).astype(np.float32)
edge *= np.where(sat<18, 1.0, 0.04)
edge *= np.where(mean>150, 1.0, 0.12)
edge = np.uint8(np.clip((edge-8)*1.7,0,85))
edge_rgba=np.zeros((H,W,4), dtype=np.uint8)
edge_rgba[:,:,:3]=np.array([246,255,250],dtype=np.uint8)
edge_rgba[:,:,3]=edge
out=Image.alpha_composite(out,Image.fromarray(edge_rgba,'RGBA'))

path=root+'/Tbilio_original_logo_nature_inside_6K.jpg'
out.convert('RGB').save(path,quality=95,subsampling=0)
print(path)
