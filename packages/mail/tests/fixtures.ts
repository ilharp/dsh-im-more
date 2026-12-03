/**
 * Raw MIME sources for inbound decoding. They go through the real `mailparser`; nothing here fakes the parser.
 *
 * Every fixture is a complete RFC 5322 message with CRLF line endings, so a test can feed it to `simpleParser`
 * unchanged.
 */

/** Join header lines and a body into one raw message. */
function message(headers: readonly string[], body: string): string {
  return `${[...headers, '', body].join('\r\n')}\r\n`
}

/** The headers most fixtures share. */
function headers(id: string, extra: readonly string[] = []): string[] {
  return [
    'From: Alice <alice@example.org>',
    'To: Bot <bot@example.com>',
    `Subject: Message ${id}`,
    'Date: Tue, 01 Jan 2030 10:00:00 +0000',
    `Message-ID: <${id}@example.org>`,
    ...extra,
  ]
}

/** A plain `text/plain` message. */
export const TEXT_MAIL = message(
  headers('plain-1', [
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ]),
  'Hello from plain text.\r\nSecond line.\r\n',
)

/** A second plain message, for scans that deliver more than one. */
export const SECOND_MAIL = message(
  headers('plain-2', [
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ]),
  'Another message.\r\n',
)

/** An HTML-only message (no `text/plain` alternative). */
export const HTML_ONLY_MAIL = message(
  headers('html-1', [
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
  ]),
  '<html><body><p>Hi &amp; bye <b>bold</b><br><a href="https://example.org/x?a=1&amp;b=2">link</a><img src="https://example.org/a.png" alt="pic"></p></body></html>\r\n',
)

/** `multipart/alternative` with both a text and an HTML part. */
export const HTML_MAIL = [
  ...headers('html-2', [
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="alt-boundary"',
  ]),
  '',
  '--alt-boundary',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'plain alternative',
  '--alt-boundary',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>html alternative with <i>italics</i></p>',
  '--alt-boundary--',
  '',
].join('\r\n')

/** `iso-8859-1` body in quoted-printable transfer encoding. */
export const LATIN1_MAIL = message(
  headers('latin1', [
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=iso-8859-1',
    'Content-Transfer-Encoding: quoted-printable',
  ]),
  'caf=E9 cr=E8me\r\n',
)

/** `gbk` body in base64 transfer encoding. */
export const GBK_MAIL = message(
  headers('gbk', [
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=gbk',
    'Content-Transfer-Encoding: base64',
  ]),
  'xOO6wyDKwL3n\r\n',
)

/** UTF-8 body in quoted-printable transfer encoding. */
export const QP_MAIL = message(
  headers('qp', [
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
  ]),
  'na=C3=AFve r=C3=A9sum=C3=A9\r\n',
)

/** UTF-8 body in base64 transfer encoding. */
export const BASE64_MAIL = message(
  headers('base64', [
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
  ]),
  'QmFzZTY0IGJvZHkg4pyT\r\n',
)

/** An RFC 2047 encoded subject and display name. */
export const RFC2047_MAIL = message(
  [
    'From: =?utf-8?B?5bCP5piO?= <alice@example.org>',
    'To: Bot <bot@example.com>',
    'Subject: =?utf-8?B?SGVsbG8g5LiW55WMIOa1i+ivlQ==?=',
    'Date: Tue, 01 Jan 2030 10:00:00 +0000',
    'Message-ID: <rfc2047@example.org>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ],
  'body\r\n',
)

/** Several `To`/`Cc` recipients, including a group and the bot itself. */
export const RECIPIENTS_MAIL = message(
  [
    'From: Alice <alice@example.org>',
    'To: bob@example.org, "Carol King" <carol@example.org>',
    'Cc: Team: dave@example.org, erin@example.org;, Bot <bot@example.com>',
    'Subject: Many recipients',
    'Date: Tue, 01 Jan 2030 10:00:00 +0000',
    'Message-ID: <recipients@example.org>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ],
  'hi\r\n',
)

/** A message addressed to someone else: the bot is not in `To` or `Cc`. */
export const UNRELATED_RECIPIENTS_MAIL = message(
  [
    'From: Alice <alice@example.org>',
    'To: Other <other@example.org>',
    'Subject: For someone else',
    'Date: Tue, 01 Jan 2030 10:00:00 +0000',
    'Message-ID: <unrelated@example.org>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ],
  'not for the bot\r\n',
)

/** A message without a `From:` header. */
export const NO_FROM_MAIL = message(
  [
    'To: Bot <bot@example.com>',
    'Subject: Anonymous',
    'Date: Tue, 01 Jan 2030 10:00:00 +0000',
    'Message-ID: <nofrom@example.org>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ],
  'anonymous\r\n',
)

/** A message the bot itself sent: it arrives back through the mailbox, sometimes as its own `Cc`. */
export const SELF_MAIL = message(
  [
    'From: Bot <bot@example.com>',
    'To: Alice <alice@example.org>',
    'Subject: Re: hello',
    'Date: Tue, 01 Jan 2030 10:00:00 +0000',
    'Message-ID: <self@example.com>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ],
  'my own message\r\n',
)

/** A message without a `Message-ID:` header. */
export const NO_ID_MAIL = message(
  [
    'From: Alice <alice@example.org>',
    'To: Bot <bot@example.com>',
    'Subject: No id',
    'Date: Tue, 01 Jan 2030 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ],
  'no message id\r\n',
)

/** A reply carrying `In-Reply-To` and a two-entry `References` chain. */
export const REPLY_MAIL = message(
  headers('reply-1', [
    'In-Reply-To: <orig@example.org>',
    'References: <root@example.org> <orig@example.org>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ]),
  'replying\r\n',
)

/** A `Reply-To:` header naming another answer address. */
export const REPLY_TO_MAIL = message(
  [
    'From: List <list@example.org>',
    'Reply-To: noreply@example.org',
    'To: Bot <bot@example.com>',
    'Subject: A list message',
    'Date: Tue, 01 Jan 2030 10:00:00 +0000',
    'Message-ID: <list@example.org>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ],
  'list body\r\n',
)

/** A `Date:` header that does not parse. */
export const BAD_DATE_MAIL = message(
  [
    'From: Alice <alice@example.org>',
    'To: Bot <bot@example.com>',
    'Subject: Bad date',
    'Date: not-a-date',
    'Message-ID: <baddate@example.org>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ],
  'bad date\r\n',
)

/** `multipart/mixed` with a text part and two attachments (an image and a PDF). */
export const ATTACH_MAIL = [
  ...headers('attach-1', [
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="mix-boundary"',
  ]),
  '',
  '--mix-boundary',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'see the attachments',
  '--mix-boundary',
  'Content-Type: image/png; name="photo.png"',
  'Content-Disposition: attachment; filename="photo.png"',
  'Content-Transfer-Encoding: base64',
  '',
  'iVBORw0KGgo=',
  '--mix-boundary',
  'Content-Type: application/pdf; name="report.pdf"',
  'Content-Disposition: attachment; filename="report.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'JVBERi0xLjQ=',
  '--mix-boundary--',
  '',
].join('\r\n')

/** `multipart/related`: an HTML body with an inline `cid:` image and an unrelated attachment. */
export const RELATED_MAIL = [
  ...headers('related-1', [
    'MIME-Version: 1.0',
    'Content-Type: multipart/related; boundary="rel-boundary"; type="text/html"',
  ]),
  '',
  '--rel-boundary',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>inline <img src="cid:chart1"> image</p>',
  '--rel-boundary',
  'Content-Type: image/png',
  'Content-ID: <chart1>',
  'Content-Disposition: inline; filename="chart.png"',
  'Content-Transfer-Encoding: base64',
  '',
  'iVBORw0KGgo=',
  '--rel-boundary--',
  '',
].join('\r\n')

/** `multipart/mixed` with an attached (`message/rfc822`) mail. */
export const NESTED_MAIL = [
  ...headers('nested-1', [
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="nest-boundary"',
  ]),
  '',
  '--nest-boundary',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'forwarded below',
  '--nest-boundary',
  'Content-Type: message/rfc822',
  'Content-Disposition: attachment; filename="forwarded.eml"',
  '',
  'From: Bob <bob@example.org>',
  'To: Alice <alice@example.org>',
  'Subject: Original',
  'Date: Tue, 01 Jan 2030 09:00:00 +0000',
  'Message-ID: <original@example.org>',
  '',
  'original body',
  '--nest-boundary--',
  '',
].join('\r\n')

/** A delivery-status report (a bounce). */
export const REPORT_MAIL = [
  'From: Mail Delivery System <MAILER-DAEMON@example.org>',
  'To: Bot <bot@example.com>',
  'Subject: Undelivered Mail Returned to Sender',
  'Date: Tue, 01 Jan 2030 10:00:00 +0000',
  'Message-ID: <dsn@example.org>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/report; report-type=delivery-status; boundary="dsn-boundary"',
  '',
  '--dsn-boundary',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'your message could not be delivered',
  '--dsn-boundary',
  'Content-Type: message/delivery-status',
  '',
  'Reporting-MTA: dns; example.org',
  'Final-Recipient: rfc822; nobody@example.org',
  'Action: failed',
  'Status: 5.1.1',
  '--dsn-boundary',
  'Content-Type: message/rfc822',
  '',
  'From: Bot <bot@example.com>',
  'To: nobody@example.org',
  'Subject: hello',
  '',
  'the original body',
  '--dsn-boundary--',
  '',
].join('\r\n')

/** An attachment-only message: no text part at all. */
export const ATTACH_ONLY_MAIL = [
  ...headers('attach-only', [
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="only-boundary"',
  ]),
  '',
  '--only-boundary',
  'Content-Type: application/pdf; name="only.pdf"',
  'Content-Disposition: attachment; filename="only.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  'JVBERi0xLjQ=',
  '--only-boundary--',
  '',
].join('\r\n')

/** A message whose body (and attachments) are empty. */
export const EMPTY_MAIL = message(
  headers('empty-1', [
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
  ]),
  '',
)

/** A message with no body and no attachment at all (a structural-only mail). */
export const NO_BODY_MAIL = message(
  headers('malformed-1', [
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed',
  ]),
  'this body has no boundary at all\r\n',
)
