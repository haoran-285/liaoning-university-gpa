import argparse
import json
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore, Thread, Timer, Lock

from moodu_ocr import OcrError, Offline, check_online, recognize_transcript
from gpa import calculate
from portal import parse_portal_text


ROOT = Path(__file__).resolve().parent
STATIC = {'/folio.webp': ('folio.webp', 'image/webp'), '/': ('index.html', 'text/html'),
          '/app.js': ('app.js', 'text/javascript'), '/style.css': ('style.css', 'text/css')}
OCR_SLOTS = BoundedSemaphore(1)
JOBS = {}
JOB_LOCK = Lock()


def forget_job(token):
    with JOB_LOCK:
        JOBS.pop(token, None)


def process_job(token, data):
    try:
        response = (200, recognize_transcript(data))
    except Offline as error:
        response = (503, {'error': str(error)})
    except OcrError as error:
        response = (422, {'error': str(error)})
    except Exception:
        response = (500, {'error': '识别失败，请稍后再试。'})
    finally:
        OCR_SLOTS.release()
    with JOB_LOCK:
        JOBS[token] = response
    cleanup = Timer(120, forget_job, args=(token,))
    cleanup.daemon = True
    cleanup.start()


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def send_data(self, status, body, media):
        self.send_response(status)
        self.send_header('Content-Type', media)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status, value):
        self.send_data(status, json.dumps(value, ensure_ascii=False).encode(), 'application/json; charset=utf-8')

    def do_GET(self):
        if self.path == '/api/ocr/health':
            try:
                check_online()
                self.send_json(200, {'ready': True})
            except OcrError as error:
                self.send_json(503, {'error': str(error)})
            return
        if self.path not in STATIC:
            self.send_json(404, {'error': '页面不存在。'})
            return
        filename, media = STATIC[self.path]
        self.send_data(200, (ROOT / filename).read_bytes(), f'{media}; charset=utf-8' if media.startswith('text/') else media)

    def do_POST(self):
        media = {'/api/ocr': 'application/octet-stream', '/api/ocr/result': 'application/json',
                 '/api/portal/text': 'text/plain', '/api/calculate': 'application/json'}.get(self.path)
        if media is None:
            self.send_json(404, {'error': '接口不存在。'})
            return
        try:
            port = self.server.server_port
            hosts = {f'127.0.0.1:{port}', f'localhost:{port}'} | getattr(self.server, 'public_hosts', set())
            origin = self.headers.get('Origin')
            host = self.headers.get('Host')
            if host not in hosts or (origin and origin not in (f'http://{host}', f'https://{host}')):
                raise ValueError('请在本机浏览器打开本程序。')
            size = int(self.headers.get('Content-Length', '0'))
            if self.headers.get_content_type() != media or not 0 < size <= (25_000_000 if media == 'application/octet-stream' else 1_000_000):
                raise ValueError('文件太大、为空，或格式不受支持。')
            data = self.rfile.read(size)
            if self.path == '/api/ocr/result':
                token = json.loads(data)
                if not isinstance(token, str) or len(token) != 43:
                    raise ValueError('无效的识别任务。')
                with JOB_LOCK:
                    response = JOBS.get(token, (404, {'error': '任务已过期，请重新识别。'}))
                    if response[0] != 202:
                        JOBS.pop(token, None)
                self.send_json(*response)
                return
            if media == 'application/octet-stream':
                if not data.startswith((b'\xff\xd8\xff', b'\x89PNG\r\n\x1a\n')):
                    raise ValueError('请上传 JPG 或 PNG 成绩单。')
                if not OCR_SLOTS.acquire(blocking=False):
                    self.send_json(429, {'error': '正在识别另一张图片，请稍后重试。'})
                    return
                token = secrets.token_urlsafe(32)
                with JOB_LOCK:
                    JOBS[token] = (202, {'pending': True})
                try:
                    Thread(target=process_job, args=(token, data), daemon=True).start()
                except RuntimeError:
                    forget_job(token)
                    OCR_SLOTS.release()
                    self.send_json(503, {'error': '识别服务繁忙，请稍后重试。'})
                    return
                self.send_json(202, {'token': token})
                return
            elif self.path == '/api/portal/text':
                result = parse_portal_text(data.decode('utf-8'))
                self.send_json(200, result)
            else:
                rows = json.loads(data)
                if not isinstance(rows, list) or len(rows) > 1000 or any(not isinstance(row, dict) for row in rows):
                    raise ValueError('课程数据格式不正确，最多可计算 1000 行。')
                self.send_json(200, calculate(rows))
        except (json.JSONDecodeError, UnicodeDecodeError):
            self.send_json(400, {'error': '课程数据格式不正确。'})
        except ValueError as error:
            self.send_json(400, {'error': str(error)})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='辽宁大学 GPA 计算器')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--bind', default='127.0.0.1')
    parser.add_argument('--public-host', action='append', default=[])
    args = parser.parse_args()
    with ThreadingHTTPServer((args.bind, args.port), Handler) as server:
        server.public_hosts = set(args.public_host)
        print(f'监听 {args.bind}:{server.server_port}', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
