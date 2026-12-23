'use strict';

if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const reveal = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      reveal.unobserve(entry.target);
      entry.target.classList.add('reveal');
      entry.target.addEventListener('animationend', () => entry.target.classList.remove('reveal'), {once: true});
    }
  }, {rootMargin: '0px 0px -24px 0px'});
  document.querySelectorAll('main > .masthead, main > section').forEach((section) => reveal.observe(section));
}

const get = (id) => document.getElementById(id);
const tbody = get('rows');
const image = get('picture');
let objectUrl;
let revision = 0;

async function post(path, body, type) {
  const response = await fetch(path, {method: 'POST', headers: {'Content-Type': type}, body});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作失败。');
  return data;
}

function status(id, message, error = false) {
  get(id).textContent = message;
  get(id).classList.toggle('error', error);
}

function invalidate() {
  const hadResult = get('credits').textContent !== '—';
  revision += 1;
  for (const id of ['gpa', 'average', 'credits']) get(id).textContent = '—';
  for (const row of tbody.rows) {
    for (const cell of [...row.cells].slice(4, 7)) cell.textContent = '—';
    row.classList.remove('invalid');
  }
  if (hadResult) status('calc-status', '课程已修改，请重新计算。');
}

function updateEmpty() {
  get('empty').hidden = tbody.rows.length > 0;
  get('portal-calc-note').hidden = !tbody.querySelector('tr[data-source="portal"]');
}

function addCourse(data = {}, focus = false) {
  const row = tbody.insertRow();
  if (data.source === 'portal') row.dataset.source = 'portal';
  const fields = [['name', '课程名称'], ['credits', '学分'], ['grade', '成绩'], ['mode', '修读方式']];
  for (const [key, label] of fields) {
    const control = document.createElement(key === 'mode' ? 'select' : 'input');
    control.name = key;
    control.setAttribute('aria-label', label);
    if (key === 'mode') {
      for (const mode of ['', '正常', '补考', '重修']) control.add(new Option(mode || '待确认', mode));
    }
    if (key === 'credits') control.inputMode = 'decimal';
    control.value = data[key] ?? (key === 'mode' ? '正常' : '');
    row.insertCell().append(control);
  }
  if (data.raw) row.cells[0].firstChild.title = `原始识别：${data.raw}`;
  for (let index = 0; index < 3; index += 1) row.insertCell().textContent = '—';
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'remove';
  remove.textContent = '删除';
  remove.addEventListener('click', () => { row.remove(); updateEmpty(); invalidate(); });
  row.insertCell().append(remove);
  if (focus) row.cells[0].firstChild.focus();
}

get('add')?.addEventListener('click', () => { addCourse({}, true); updateEmpty(); invalidate(); });
tbody.addEventListener('input', invalidate);

function updateSelection() {
  const region = get('region').value;
  const split = Number(get('split').value);
  get('split-label').hidden = get('selection').hidden = region === 'all';
  get('selection').style.left = region === 'right' ? `${split}%` : '0';
  get('selection').style.width = `${region === 'right' ? 100 - split : split}%`;
  get('split').setAttribute('aria-valuetext', `距左边 ${split}%`);
}
get('region')?.addEventListener('change', updateSelection);
get('split')?.addEventListener('input', updateSelection);

const offlineNotice = 'OCR服务暂时离线，如需使用请联系管理员。';
let healthCheck = 0;

async function updateSource() {
  const current = ++healthCheck;
  const portal = get('source').value === 'portal';
  get('portal-options').hidden = !portal;
  get('image-import').hidden = portal;
  get('image-hint').textContent = '上传清晰的 JPG 或 PNG，保留课程表头。双栏成绩单可整张识别，建议先遮挡姓名和学号。';
  get('region').value = 'all';
  updateSelection();
  status('ocr-status', '');
  if (!portal) {
    try {
      const response = await fetch('/api/ocr/health', {cache: 'no-store'});
      if (!response.ok && current === healthCheck) status('ocr-status', offlineNotice, true);
    } catch {
      if (current === healthCheck) status('ocr-status', offlineNotice, true);
    }
  }
}
get('source')?.addEventListener('change', updateSource);
if (get('source')) updateSource();

get('import-text').addEventListener('click', async () => {
  const content = get('portal-text').value.trim();
  get('portal-raw-box').hidden = true;
  if (!content) {
    status('portal-status', '请先粘贴「全部及格成绩」页面。', true);
    return;
  }
  get('import-text').disabled = true;
  try {
    const result = await post('/api/portal/text', content, 'text/plain; charset=utf-8');
    get('portal-raw').textContent = result.unmatched.join('\n');
    get('portal-raw-box').hidden = !result.unmatched.length;
    if (!result.rows.length) {
      status('portal-status', '没有找到课程。请完整复制含表头和课程行的页面。', true);
      return;
    }
    for (const course of result.rows) addCourse(course);
    invalidate();
    updateEmpty();
    status('portal-status', [
      `已添加 ${result.rows.length} 门，修读方式默认设为「正常」，可在课程表中核对修改。`,
      result.unmatched.length ? `${result.unmatched.length} 行未导入。` : '',
      ...result.notices,
    ].filter(Boolean).join(' '));
  } catch (error) {
    status('portal-status', error.message, true);
  } finally {
    get('import-text').disabled = false;
  }
});

get('file')?.addEventListener('change', () => {
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  get('ocr').disabled = true;
  get('preview').hidden = true;
  const file = get('file').files[0];
  if (!file) return;
  status('ocr-status', '正在打开图片…');
  image.onload = () => {
    get('ocr').disabled = false;
    get('preview').hidden = false;
    status('ocr-status', '图片已就绪。');
    updateSelection();
  };
  image.onerror = () => status('ocr-status', '无法打开图片，请换用 JPG 或 PNG。', true);
  objectUrl = URL.createObjectURL(file);
  image.src = objectUrl;
});

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('无法读取选区，请尝试尺寸更小的图片。'));
  }));
}

function makeCrop() {
  const region = get('region').value;
  const fullWidth = image.naturalWidth;
  const height = image.naturalHeight;
  const split = Math.round(fullWidth * Number(get('split').value) / 100);
  const left = region === 'right' ? split : 0;
  const width = region === 'left' ? split : fullWidth - left;
  const scale = Math.min(1, 3200 / Math.max(width, height), Math.sqrt(4800000 / (width * height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.imageSmoothingQuality = 'high';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, left, 0, width, height, 0, 0, canvas.width, canvas.height);
  return canvasBlob(canvas);
}

async function readTranscript() {
  const file = get('file').files[0];
  const original = get('region').value === 'all' && ['image/jpeg', 'image/png'].includes(file.type)
    && file.size <= 25000000 && Math.max(image.naturalWidth, image.naturalHeight) <= 20000
    && image.naturalWidth * image.naturalHeight <= 40000000;
  const task = await post('/api/ocr', original ? file : await makeCrop(), 'application/octet-stream');
  const started = Date.now();
  while (Date.now() - started < 1350000) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    const result = await post('/api/ocr/result', JSON.stringify(task.token), 'application/json');
    if (!result.pending) return result;
    status('ocr-status', `墨读正在识别成绩单，已等待 ${Math.round((Date.now() - started) / 1000)} 秒…`);
  }
  throw new Error('识别等待时间过长，请稍后重试。');
}

get('ocr')?.addEventListener('click', async () => {
  const notice = '所选图片将发送至墨读 OCR 服务。建议先遮挡姓名、学号等个人信息。\n\n';
  if (!window.confirm(notice + 'OCR 识别结果可能有误。请对照原图逐项核对课程名称、学分、成绩（分数）及修读方式，如有错误请手动修改。计算结果仅供参考，具体以教务系统实际显示为准。\n\n是否继续识别？')) return;
  healthCheck++;
  const controls = ['ocr', 'file', 'region', 'split', 'source'].map(get).filter(Boolean);
  controls.forEach(control => { control.disabled = true; });
  status('ocr-status', '正在通过墨读识别成绩单…');
  try {
    const result = await readTranscript();
    for (const course of result.rows) addCourse(course);
    if (result.rows.length) {
      invalidate();
      updateEmpty();
      status('ocr-status', `已添加 ${result.rows.length} 行；${result.unmatched.length} 行文字未匹配。请与原图核对。`);
    } else {
      status('ocr-status', '没有识别出课程行。请确认图片含完整课程表头，或手动录入。', true);
    }
  } catch (error) {
    status('ocr-status', (error instanceof TypeError || error instanceof SyntaxError)
      ? offlineNotice : error.message, true);
  } finally {
    controls.forEach(control => { control.disabled = false; });
  }
});

get('calculate').addEventListener('click', async () => {
  const button = get('calculate');
  button.disabled = true;
  const current = revision;
  const rows = [...tbody.rows].map((row) => ({
    ...Object.fromEntries([...row.querySelectorAll('input,select')].map((control) => [control.name, control.value])),
    source: row.dataset.source,
  }));
  try {
    const result = await post('/api/calculate', JSON.stringify(rows), 'application/json');
    if (current !== revision) return;
    result.details.forEach((detail, index) => {
      const row = tbody.rows[index];
      row.cells[4].textContent = detail.points ?? '—';
      row.cells[5].textContent = detail.weighted ?? '—';
      row.cells[6].textContent = detail.errors.join('；') || detail.status;
      row.classList.toggle('invalid', detail.errors.length > 0);
    });
    if (result.invalid) {
      status('calc-status', `还有 ${result.invalid} 行待修正。修正后重新计算。`, true);
      return;
    }
    get('gpa').textContent = result.gpa ?? '—';
    get('average').textContent = result.average ?? '—';
    get('credits').textContent = result.credits;
    const noGpa = result.gpa === null ? '没有可用于 GPA 的正学分。' : '';
    const noAverage = result.gpa !== null && result.average === null
      ? '实际 GPA 不在 1–4 的换算范围内，无法换算百分制成绩。' : '';
    status('calc-status', `已排除 ${result.excluded} 条四六级记录。${noGpa}${noAverage}`);
  } catch (error) {
    status('calc-status', error.message, true);
  } finally {
    button.disabled = false;
  }
});
