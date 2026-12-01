"""One-shot collector. Credentials are supplied by the local DPAPI launcher."""
import json
import os
from pathlib import Path
import smtplib
import ssl
import http.client
from email.message import EmailMessage
from urllib.request import Request, urlopen
from urllib.parse import urlsplit


class ProxySMTPSSL(smtplib.SMTP_SSL):
    def _get_socket(self, host, port, timeout):
        proxy = urlsplit(os.environ['SUW_SMTP_PROXY'])
        if proxy.scheme != 'http' or not proxy.hostname or proxy.username:
            raise ValueError('Unsupported SMTP proxy')
        tunnel = http.client.HTTPConnection(proxy.hostname, proxy.port or 80, timeout=timeout)
        tunnel.set_tunnel(host, port)
        tunnel.connect()
        return self.context.wrap_socket(tunnel.sock, server_hostname=host)


def main():
    folder = Path(os.environ['LOCALAPPDATA']) / 'SUW-Translation' / 'frontend-logs'
    folder.mkdir(parents=True, exist_ok=True)
    state = folder / 'cursor.json'
    cursor = json.loads(state.read_text())['id'] if state.exists() else 0
    base = os.environ['SUPABASE_URL'].rstrip('/')
    secret = os.environ['SUPABASE_SERVICE_ROLE_KEY']
    req = Request(base + '/rest/v1/frontend_events?select=*&order=id.asc&limit=200&id=gt.' + str(int(cursor)),
                  headers={'apikey': secret, 'Authorization': 'Bearer ' + secret})
    with urlopen(req, timeout=20) as response:
        rows = json.load(response)
    if not rows:
        print('没有新增前端错误')
        return
    # Stable per-ID files avoid duplicate log records when SMTP needs a retry.
    for row in rows:
        (folder / (str(row['id']) + '.json')).write_text(json.dumps(row, ensure_ascii=False), encoding='utf-8')
    config = json.loads(os.environ['SUW_REVIEW_SMTP'].lstrip('\ufeff'))
    message = EmailMessage()
    message['From'], message['To'] = config['sender'], config['recipient']
    message['Subject'] = '国际宏观网站错误汇总 · ' + str(len(rows)) + ' 条'
    message.set_content('\n'.join(
        f"{r['created_at']} | 题目 {r['exercise'] or '公共页面'} | {r['action']} | {r['code']} | HTTP {r['status']} | {r['duration']}ms"
        for r in rows) + '\n\n详细定位（旧日志可能为空）：\n' + '\n'.join(json.dumps(r.get('details', {}), ensure_ascii=False) for r in rows))
    context = ssl.create_default_context()
    if config['mode'] == 'ssl':
        smtp_class = ProxySMTPSSL if os.environ.get('SUW_SMTP_PROXY') else smtplib.SMTP_SSL
        client = smtp_class(config['host'], int(config['port']), timeout=20, context=context)
    elif config['mode'] == 'starttls':
        client = smtplib.SMTP(config['host'], int(config['port']), timeout=20)
    else:
        raise ValueError('Unsupported SMTP mode')
    with client:
        if config['mode'] == 'starttls':
            client.starttls(context=context)
        client.login(config['sender'], os.environ['SUW_REVIEW_SMTP_PASSWORD'])
        client.send_message(message)
    # Advance only after SMTP accepts the digest; a failure remains retryable.
    temp = state.with_suffix('.tmp')
    temp.write_text(json.dumps({'id': rows[-1]['id']}))
    temp.replace(state)
    print('已汇总发送前端错误：', len(rows))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Do not print URLs, mail passwords, or service-role keys.
        print('日志收集或邮件发送失败：' + type(exc).__name__)
        raise SystemExit(1)
