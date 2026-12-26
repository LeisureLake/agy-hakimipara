#!/usr/bin/env python3
"""Pure stdlib parser for .xlsx (including WPS variants) and .docx files with zip-bomb guard."""
import sys
import zipfile
import xml.etree.ElementTree as ET

MAX_XML_BYTES = 20 * 1024 * 1024
MAX_SHEETS = 12
MAX_ROWS_PER_SHEET = 500


def safe_read_member(zf, name):
    info = zf.getinfo(name)
    if info.file_size > MAX_XML_BYTES:
        raise ValueError(f"XML member too large: {name} ({info.file_size} bytes)")
    return zf.read(name)


def detect(file_path):
    with zipfile.ZipFile(file_path, "r") as z:
        names = set(z.namelist())
        if "xl/workbook.xml" in names:
            print(".xlsx")
        elif "word/document.xml" in names:
            print(".docx")
        else:
            print(".zip")


def parse_xlsx(file_path):
    with zipfile.ZipFile(file_path, "r") as z:
        names = set(z.namelist())
        ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        ss = []
        if "xl/sharedStrings.xml" in names:
            root = ET.fromstring(safe_read_member(z, "xl/sharedStrings.xml"))
            for si in root.findall("m:si", ns):
                ss.append("".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")))
        wb_root = ET.fromstring(safe_read_member(z, "xl/workbook.xml"))
        rel_map = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rels_root = ET.fromstring(safe_read_member(z, "xl/_rels/workbook.xml.rels"))
            rel_map = {rel.attrib.get("Id"): rel.attrib.get("Target", "") for rel in rels_root}
        sheets = []
        for sh in wb_root.findall(".//m:sheet", ns):
            sname = sh.attrib.get("name", "Sheet")
            rid = sh.attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
            t = rel_map.get(rid, "").lstrip("/")
            if t and not t.startswith("xl/"):
                t = "xl/" + t
            sheets.append((sname, t))
        parts = []
        for sname, t in sheets[:MAX_SHEETS]:
            if t not in names:
                continue
            sroot = ET.fromstring(safe_read_member(z, t))
            rows = []
            for row in sroot.findall(".//m:sheetData/m:row", ns)[:MAX_ROWS_PER_SHEET]:
                vals = []
                for c in row.findall("m:c", ns):
                    ct = c.attrib.get("t")
                    v_el = c.find("m:v", ns)
                    is_el = c.find("m:is", ns)
                    val = ""
                    if ct == "s" and v_el is not None and v_el.text is not None:
                        idx = int(v_el.text)
                        val = ss[idx] if 0 <= idx < len(ss) else ""
                    elif ct == "inlineStr" and is_el is not None:
                        val = "".join(x.text or "" for x in is_el.iter() if x.tag.endswith("}t"))
                    elif v_el is not None and v_el.text is not None:
                        val = v_el.text
                    val = val.replace("\r\n", " ").replace("\n", " ").strip()
                    if val:
                        vals.append(val)
                if vals:
                    rows.append(" | ".join(vals))
            if rows:
                parts.append(f"=== Sheet: {sname} ===\n" + "\n".join(rows))
        print("\n\n".join(parts))


def parse_docx(file_path):
    with zipfile.ZipFile(file_path, "r") as z:
        root = ET.fromstring(safe_read_member(z, "word/document.xml"))
        paras = []
        for p in root.iter():
            if p.tag.endswith("}p"):
                txt = "".join(t.text or "" for t in p.iter() if t.tag.endswith("}t")).strip()
                if txt:
                    paras.append(txt)
        print("\n".join(paras))


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(2)
    mode, target_path = sys.argv[1], sys.argv[2]
    if mode == "detect":
        detect(target_path)
    elif mode == "xlsx":
        parse_xlsx(target_path)
    elif mode == "docx":
        parse_docx(target_path)
    else:
        sys.exit(2)
