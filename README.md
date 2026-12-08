# MR.JOM Download

ดาวน์โหลดคลิปจากลิงก์ YouTube, Facebook, TikTok, Instagram, X, Vimeo และอีกกว่า 1,000 เว็บ ที่ **ความละเอียดสูงสุดของต้นทาง** (ไม่บีบอัดซ้ำ) พร้อมแดชบอร์ดเครือข่าย — สำหรับ macOS และ Windows

## ดาวน์โหลด

ไปที่ **[Releases ล่าสุด](https://github.com/wudcc-web/mrjom-download/releases/latest)** แล้วเลือกไฟล์ตามเครื่อง

| เครื่อง | ไฟล์ |
|---|---|
| Mac ชิป Apple (M1–M4) | `MRJOM-Download-<เวอร์ชัน>-mac-arm64.dmg` |
| Mac ชิป Intel | `MRJOM-Download-<เวอร์ชัน>-mac-x64.dmg` |
| Windows 10/11 | `MRJOM-Download-Setup-<เวอร์ชัน>-x64.exe` |

### ติดตั้งบน Mac
1. เปิดไฟล์ `.dmg` แล้วลาก **MR.JOM Download** ไปไว้ในโฟลเดอร์ **Applications**
2. แอปยังไม่ได้ลงทะเบียนกับ Apple ครั้งแรกให้เปิด Terminal แล้ววางคำสั่งนี้ครั้งเดียว:
   ```
   xattr -cr "/Applications/MR.JOM Download.app"
   ```
3. เปิดแอปจาก Launchpad / Spotlight ได้ตามปกติ

### ติดตั้งบน Windows
1. เปิดไฟล์ `Setup .exe`
2. ถ้าขึ้นหน้าจอ "Windows protected your PC" ให้กด **More info → Run anyway**

## ความสามารถ
- 3 โหมด: **ต้นฉบับสูงสุด** (ถึง 4K/8K) · **พร้อมตัดต่อ** (Premiere / Final Cut — แปลงเป็น ProRes 422 HQ เฉพาะเมื่อจำเป็น) · **เสียง WAV**
- วางหลายลิงก์พร้อมกัน, ดูตัวอย่างก่อนโหลด, คิวพร้อมความเร็ว/เวลาที่เหลือ, ประวัติ
- กราฟ Bandwidth Inbound / Outbound (5 นาที · 1 ชั่วโมง · 24 ชั่วโมง), วัดความเร็วอินเทอร์เน็ต, IP / ISP / Gateway / DNS, ข้อมูลเครื่อง
- ทำงานอยู่ที่แถบเมนู (Mac) / ถาดระบบ (Windows) แม้ปิดหน้าต่าง และเปิดเองเมื่อเปิดเครื่อง (ปิดได้ในตั้งค่า)
- อัปเดต yt-dlp อัตโนมัติวันละครั้ง และแจ้งเตือนเมื่อแอปมีเวอร์ชันใหม่

> ใช้เฉพาะกับคลิปที่หน่วยงานมีสิทธิ์ใช้งานหรือได้รับอนุญาตจากเจ้าของ

## สำหรับนักพัฒนา
```bash
npm install
node scripts/fetch-bins.js        # โหลด yt-dlp + FFmpeg ของเครื่องนี้ลง bin/current
npm start
```
ออกเวอร์ชันใหม่: แก้ `version` ใน `package.json` แล้ว push tag เช่น `git tag v3.0.1 && git push --tags` — GitHub Actions จะสร้าง .dmg / .exe และขึ้น Releases ให้เอง

เครื่องมือที่ใช้: [yt-dlp](https://github.com/yt-dlp/yt-dlp) (Unlicense), [FFmpeg](https://ffmpeg.org) (GPL), [Electron](https://www.electronjs.org) (MIT)
