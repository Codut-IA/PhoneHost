"""Versões contratuais e comprovantes de aceite da Vereda."""
import hashlib
import json
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VERSION = "1.1"


class ContractText(HTMLParser):
    """Extrai os parágrafos da página pública, sem navegação nem campos dinâmicos."""

    def __init__(self):
        super().__init__()
        self.inside = False
        self.collecting = False
        self.paragraphs = []
        self.buffer = []

    def handle_starttag(self, tag, attrs):
        if tag == "article":
            self.inside = True
        if self.inside and tag in ("p", "h1", "h2", "h3", "span") and "data-supplier" not in dict(attrs):
            self.collecting = True

    def handle_data(self, data):
        if self.collecting:
            self.buffer.append(data)

    def handle_endtag(self, tag):
        if tag == "article":
            self.inside = False
        if self.collecting and tag in ("p", "h1", "h2", "h3", "span"):
            self.paragraphs.append(" ".join("".join(self.buffer).split()))
            self.buffer.clear()
            self.collecting = False


def setup(c):
    c.execute("""CREATE TABLE IF NOT EXISTS legal_documents(
                 version TEXT PRIMARY KEY, digest TEXT NOT NULL, body TEXT NOT NULL)""")
    c.execute("""CREATE TABLE IF NOT EXISTS account_acceptance(
                 uid INTEGER PRIMARY KEY REFERENCES users, accepted INTEGER NOT NULL,
                 version TEXT NOT NULL REFERENCES legal_documents)""")
    parser = ContractText()
    parser.feed((ROOT.parent / "central" / "termos.html").read_text(encoding="utf-8"))
    parser.close()
    current = "\n\n".join(parser.paragraphs)
    legacy = (ROOT / "termos-1.0.txt").read_text(encoding="utf-8").strip()
    for version, body in (("1.0", legacy), (VERSION, current)):
        if not body.startswith("Versão " + version + " · "):
            raise ValueError("Confira a versão dos termos antes de iniciar.")
        digest = hashlib.sha256(body.encode()).hexdigest()
        c.execute("INSERT OR IGNORE INTO legal_documents VALUES(?,?,?)", (version, digest, body))
        saved = c.execute("SELECT digest FROM legal_documents WHERE version=?", (version,)).fetchone()
        if saved[0] != digest:
            raise ValueError("Texto contratual alterado. Publique uma nova versão dos termos.")


def contract(c, uid, order_id):
    row = c.execute("SELECT contract FROM orders WHERE uid=? AND id=?", (uid, order_id)).fetchone()
    if not row or not row["contract"]:
        return None
    version = json.loads(row["contract"]).get("version")
    document = c.execute("SELECT version,digest,body FROM legal_documents WHERE version=?", (version,)).fetchone()
    return dict(document) if document else None
