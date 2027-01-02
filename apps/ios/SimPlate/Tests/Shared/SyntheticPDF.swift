import Foundation

/// Builds small synthetic PDFs from text so tests control every byte, including `/Rotate`. Nothing here
/// reads a chart. Every page a review can see carries the synthetic label.
enum SyntheticPDF {
    struct Image {
        var name: String
        var width: Int
        var height: Int
        /// 8-bit gray samples, `width * height` bytes.
        var samples: Data
    }

    struct Page {
        var mediaWidth: Int
        var mediaHeight: Int
        var rotate = 0
        var content: String
        var images: [Image] = []
    }

    static let label = "SYNTHETIC FIXTURE - NOT FOR NAVIGATION"

    /// One revision of the file. `title` goes to the document info dictionary. `paddingBytes` adds that many
    /// bytes of binary comment lines after the header, so a test can reach an exact file size while the
    /// file stays a valid PDF.
    static func build(pages: [Page], title: String = "SYNTHETIC FIXTURE", paddingBytes: Int = 0) -> Data {
        var out = Data("%PDF-1.7\n%\u{00E2}\u{00E3}\u{00CF}\u{00D3}\n".utf8)
        if paddingBytes > 0 { out.append(commentPadding(count: paddingBytes)) }
        var offsets: [Int] = []

        func add(_ body: Data) {
            offsets.append(out.count)
            out.append(Data("\(offsets.count) 0 obj\n".utf8))
            out.append(body)
            out.append(Data("\nendobj\n".utf8))
        }
        func add(_ text: String) { add(Data(text.utf8)) }

        // Objects 1 to 5 are fixed. Each page then takes one page object, one content stream and its images.
        let firstPageObject = 6
        var next = firstPageObject
        var layout: [(page: Int, content: Int, images: [Int])] = []
        for page in pages {
            let pageID = next
            let contentID = next + 1
            let imageIDs = page.images.indices.map { next + 2 + $0 }
            layout.append((pageID, contentID, imageIDs))
            next += 2 + page.images.count
        }

        add("<< /Type /Catalog /Pages 2 0 R >>")
        add(
            "<< /Type /Pages /Count \(pages.count) /Kids [\(layout.map { "\($0.page) 0 R" }.joined(separator: " "))] >>"
        )
        add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
        add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")
        add("<< /Title (\(escape(title))) /Subject (\(label)) /Producer (SimPlate test fixtures) >>")

        for (index, page) in pages.enumerated() {
            let ids = layout[index]
            let xobjects =
                page.images.isEmpty
                ? ""
                : "/XObject << \(zip(page.images, ids.images).map { "/\($0.name) \($1) 0 R" }.joined(separator: " ")) >>"
            add(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 \(page.mediaWidth) \(page.mediaHeight)] "
                    + "/Rotate \(page.rotate) /Resources << /Font << /F1 3 0 R /F2 4 0 R >> \(xobjects) >> "
                    + "/Contents \(ids.content) 0 R >>"
            )
            add(stream("", Data(page.content.utf8)))
            for image in page.images {
                add(
                    stream(
                        "/Type /XObject /Subtype /Image /Width \(image.width) /Height \(image.height) "
                            + "/ColorSpace /DeviceGray /BitsPerComponent 8",
                        image.samples))
            }
        }

        let xref = out.count
        var table = "xref\n0 \(offsets.count + 1)\n0000000000 65535 f \n"
        for offset in offsets { table += String(format: "%010d 00000 n \n", offset) }
        table += "trailer\n<< /Size \(offsets.count + 1) /Root 1 0 R /Info 5 0 R >>\nstartxref\n\(xref)\n%%EOF\n"
        out.append(Data(table.utf8))
        return out
    }

    private static func stream(_ entries: String, _ payload: Data) -> Data {
        var body = Data("<< \(entries) /Length \(payload.count) >>\nstream\n".utf8)
        body.append(payload)
        body.append(Data("\nendstream".utf8))
        return body
    }

    private static func escape(_ text: String) -> String {
        text.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "(", with: "\\(")
            .replacingOccurrences(of: ")", with: "\\)")
    }

    // MARK: Fixtures

    /// A 200 x 100 point page with a red and a green square, 30 points above the bottom edge, centered
    /// 30 points in from the left and right edges of the unrotated page.
    static func markerPage(rotate: Int) -> Data {
        build(
            pages: [
                Page(
                    mediaWidth: 200, mediaHeight: 100, rotate: rotate,
                    content: "1 0 0 rg 20 20 20 20 re f 0 0.7 0 rg 160 20 20 20 re f")
            ])
    }

    /// Deterministic pseudorandom bytes. The same seed gives the same bytes on every run.
    static func noise(count: Int, seed: UInt32) -> Data {
        var state = seed == 0 ? 0x9E37_79B9 : seed
        var bytes = [UInt8](repeating: 0, count: count)
        for index in 0..<count {
            state ^= state << 13
            state ^= state >> 17
            state ^= state << 5
            bytes[index] = UInt8(truncatingIfNeeded: state >> 8)
        }
        return Data(bytes)
    }

    /// Like the repository's large fixture: A4 pages, each with one 400 x 400 incompressible 8-bit image.
    /// It is built here so the benchmark needs no generated file, and it is not byte-identical to that fixture.
    static func largeDocument(pages count: Int = 240) -> Data {
        let pages = (0..<count).map { index -> Page in
            let content = """
                BT /F2 18 Tf 36 770 Td (Large synthetic document, page \(index + 1) of \(count)) Tj ET
                BT /F1 10 Tf 36 750 Td (Pseudorandom image data. No chart content. \(label)) Tj ET
                q 300 0 0 300 147.5 200 cm /Im0 Do Q
                1 w 147.5 200 300 300 re S
                """
            return Page(
                mediaWidth: 595, mediaHeight: 842, content: content,
                images: [
                    Image(
                        name: "Im0", width: 400, height: 400,
                        samples: noise(count: 400 * 400, seed: 20_261_230 &+ UInt32(index) &* 0x9E37_79B1))
                ])
        }
        return build(pages: pages, title: "SYNTHETIC FIXTURE: large document")
    }

    /// `count` bytes of comment lines. Every line starts with `%`, ends with a line feed and holds bytes
    /// of 0x80 or above, which no PDF syntax reads as a line break.
    private static func commentPadding(count: Int) -> Data {
        precondition(count >= 2)
        var bytes = (0..<count).map { UInt8(0x80 | (($0 &* 31 &+ 7) & 0x7F)) }
        var position = 0
        while position < count {
            if position > 0 { bytes[position - 1] = 0x0A }
            bytes[position] = 0x25
            position += 256
        }
        bytes[count - 1] = 0x0A
        return Data(bytes)
    }

    /// A valid PDF with exactly `size` bytes.
    static func build(pages: [Page], title: String = "SYNTHETIC FIXTURE", exactSize size: Int) -> Data {
        let base = build(pages: pages, title: title).count
        precondition(size >= base + 2)
        return build(pages: pages, title: title, paddingBytes: size - base)
    }
}
