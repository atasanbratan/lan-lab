//! `sys::docx_text`: plain text of a .docx (used to import exam papers). The test builds a
//! minimal .docx with the `zip` crate.

use labcore::sys::docx_text;
use std::io::Write;
use std::path::PathBuf;

fn make_docx(name: &str, body: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!("lanlab-{}-{name}.docx", std::process::id()));
    let mut z = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    let opt = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    z.start_file("[Content_Types].xml", opt).unwrap();
    z.write_all(br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#).unwrap();
    z.start_file("word/document.xml", opt).unwrap();
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{body}<w:sectPr/></w:body></w:document>"#
    );
    z.write_all(xml.as_bytes()).unwrap();
    z.finish().unwrap();
    path
}

fn para(runs: &str) -> String {
    format!(r#"<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr>{runs}</w:p>"#)
}
fn run(t: &str) -> String {
    format!(r#"<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>"#)
}

#[test]
fn paragraphs_runs_tabs_breaks_and_entities() {
    let body = [
        para(&(run("1. Pick ") + &run("one"))),
        para(&run("A. x &lt; y")),
        para(&(run("B.") + "<w:tab/>" + &run("&quot;Tom&quot; &amp; Jerry&apos;s"))),
        para(&(run("line") + "<w:br/>" + &run("break"))),
        para(&run("Answer: B — Übung 答案")),
        para(&run("literal &amp;lt;tag&amp;gt;")),
    ]
    .concat();
    let p = make_docx("basic", &body);
    let text = docx_text(&p).unwrap();
    std::fs::remove_file(&p).ok();
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    assert_eq!(
        lines,
        vec!["1. Pick one", "A. x < y", "B.\t\"Tom\" & Jerry's", "line", "break", "Answer: B — Übung 答案", "literal &lt;tag&gt;"]
    );
}

#[test]
fn empty_document_gives_blank_text() {
    let p = make_docx("empty", "");
    let text = docx_text(&p).unwrap();
    std::fs::remove_file(&p).ok();
    assert!(text.trim().is_empty(), "{text:?}");
}

#[test]
fn not_a_docx_is_an_error() {
    let p = std::env::temp_dir().join(format!("lanlab-{}-bad.docx", std::process::id()));
    std::fs::write(&p, b"this is not a zip").unwrap();
    assert!(docx_text(&p).is_err());
    std::fs::remove_file(&p).ok();
    assert!(docx_text(&std::env::temp_dir().join("lanlab-does-not-exist.docx")).is_err());
}

#[test]
fn zip_without_document_xml_is_an_error() {
    let path = std::env::temp_dir().join(format!("lanlab-{}-nodoc.docx", std::process::id()));
    let mut z = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
    z.start_file("hello.txt", zip::write::SimpleFileOptions::default()).unwrap();
    z.write_all(b"hi").unwrap();
    z.finish().unwrap();
    assert!(docx_text(&path).is_err());
    std::fs::remove_file(&path).ok();
}
