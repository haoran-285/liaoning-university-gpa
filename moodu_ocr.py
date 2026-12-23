import json
import os
import re
import secrets
import time
from http.client import HTTPException, HTTPSConnection
from urllib.parse import urlsplit

from gpa import MODES, clean


class OcrError(Exception):
    pass


HEADER_KEYS = {
    '课程名称': 'name', '课程名': 'name', '科目名称': 'name', '科目': 'name',
    '学分': 'credits', '成绩': 'grade', '考试成绩': 'grade',
    '修读方式': 'mode', '修读类型': 'mode',
}


OFFLINE = 'OCR服务暂时离线，如需使用请联系管理员。'


class Offline(OcrError):
    pass


def request(path, method='GET', body=None, content_type=None, timeout=15):
    base = urlsplit(os.environ.get('OCR_BASE_URL', ''))
    key = os.environ.get('OCR_API_KEY', '').strip()
    if base.scheme != 'https' or not base.hostname or not key:
        raise Offline(OFFLINE)
    headers = {'Authorization': 'Bearer ' + key}
    if content_type:
        headers['Content-Type'] = content_type
    connection = HTTPSConnection(base.hostname, base.port, timeout=timeout)
    try:
        connection.request(method, base.path.rstrip('/') + path, body=body, headers=headers)
        response = connection.getresponse()
        if response.status == 429:
            raise OcrError('OCR 服务正在处理其他任务，请稍后重试。')
        if response.status in (400, 413, 422):
            raise OcrError('图片无法读取，请使用清晰的 JPG 或 PNG 成绩单。')
        if response.status != 200 and not (method == 'POST' and response.status == 202):
            raise Offline(OFFLINE)
        return json.loads(response.read(4_000_000))
    except (OSError, HTTPException, ValueError):
        raise Offline(OFFLINE) from None
    finally:
        connection.close()


def check_online():
    health = request('/health', timeout=5)
    if not isinstance(health, dict) or health.get('ready') is not True:
        raise Offline(OFFLINE)


def parse_tables(tables):
    rows = []
    for table in tables:
        groups = []
        for cells in table['rows']:
            fields = {int(cell['col']): clean(cell.get('text')) for cell in cells}
            columns = []
            for position, text in sorted(fields.items()):
                field = HEADER_KEYS.get(''.join(text.split()))
                if field == 'name':
                    columns.append({})
                if columns and field:
                    columns[-1][field] = position
            headers = [group for group in columns if {'name', 'credits', 'grade'} <= group.keys()]
            if headers:
                groups = [(header, []) for header in headers]
                rows.extend(records for _, records in groups)
                continue
            if any(re.match(r'^(已修总学分|总学分|平均学分绩点|学位|备注)$', value) for value in fields.values()):
                break
            for header, records in groups:
                row = {key: fields.get(column, '') for key, column in header.items()}
                for field in ('credits', 'grade', 'mode'):
                    row[field] = ''.join(row.get(field, '').split())
                if not any(re.search(r'[\w]', row[key]) for key in ('name', 'credits', 'grade')):
                    continue
                if row['mode'] not in MODES:
                    row['mode'] = ''
                records.append(row)
    return {'rows': [row for group in rows for row in group], 'unmatched': []}


def recognize_transcript(image):
    check_online()
    boundary = secrets.token_hex(20)
    extension = 'jpg' if image.startswith(b'\xff\xd8\xff') else 'png'
    mime = 'image/jpeg' if extension == 'jpg' else 'image/png'
    prefix = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; '
              f'filename="transcript.{extension}"\r\nContent-Type: {mime}\r\n\r\n')
    body = prefix.encode() + image + f'\r\n--{boundary}--\r\n'.encode()
    task = request('/tasks?mode=auto', 'POST', body, 'multipart/form-data; boundary=' + boundary, 90)
    task_id = task.get('id') if isinstance(task, dict) else None
    if not isinstance(task_id, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,80}', task_id):
        raise Offline(OFFLINE)
    path = '/tasks/' + task_id
    deadline = time.monotonic() + 1200
    finished = False
    try:
        while time.monotonic() < deadline:
            time.sleep(2)
            state = request(path)['status']
            if state in ('done', 'failed'):
                finished = True
                if state == 'failed':
                    check_online()
                    raise OcrError('识别失败，请检查图片是否清晰，或分栏重试。')
                return parse_tables(request(path + '/tables'))
            if state not in ('queued', 'running'):
                raise Offline(OFFLINE)
        raise OcrError('识别等待时间过长，请稍后重试。')
    except (KeyError, ValueError, TypeError, AttributeError):
        raise OcrError('未能读取成绩表，请保留表头并重新上传。') from None
    finally:
        if finished:
            try:
                request(path, 'DELETE')
            except OcrError:
                pass
