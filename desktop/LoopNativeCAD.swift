// CAD files saved in a design app's own format (SolidWorks, Inventor, Revit,
// AutoCAD's DWG and the like), which no reader outside that app opens. Where
// the folder holds an export of one under the same name (Bracket.step beside
// Bracket.SLDPRT), The Loop draws the export in its place and says so;
// otherwise it says which export would show here.

import Foundation

enum LoopNativeCAD {
    struct Format: Equatable {
        /// "SolidWorks parts".
        let what: String
        /// The open format the app exports that Lasso draws: "STEP", "IFC", "DXF".
        let export: String
    }

    static let formats: [String: Format] = [
        "sldprt": Format(what: "SolidWorks parts", export: "STEP"),
        "sldasm": Format(what: "SolidWorks assemblies", export: "STEP"),
        "slddrw": Format(what: "SolidWorks drawings", export: "DXF"),
        "ipt": Format(what: "Inventor parts", export: "STEP"),
        "iam": Format(what: "Inventor assemblies", export: "STEP"),
        "f3d": Format(what: "Fusion designs", export: "STEP"),
        "catpart": Format(what: "CATIA parts", export: "STEP"),
        "catproduct": Format(what: "CATIA products", export: "STEP"),
        "x_t": Format(what: "Parasolid models", export: "STEP"),
        "x_b": Format(what: "Parasolid models", export: "STEP"),
        "igs": Format(what: "IGES models", export: "STEP"),
        "iges": Format(what: "IGES models", export: "STEP"),
        "3dm": Format(what: "Rhino models", export: "STEP"),
        "dwg": Format(what: "AutoCAD DWG drawings", export: "DXF"),
        "dgn": Format(what: "MicroStation drawings", export: "DXF"),
        "rvt": Format(what: "Revit models", export: "IFC"),
    ]

    /// Exports Lasso draws, best first: models and plans before a PDF of the drawing.
    static let drawnExports = ["step", "stp", "ifc", "dxf", "stl", "obj", "usdz", "pdf"]

    static func format(of fileExtension: String) -> Format? {
        formats[fileExtension.lowercased()]
    }

    /// The file in the same folder with the same name that Lasso draws, if `source` is a native CAD file.
    static func export(of source: LoopSource, among files: [LoopSource]) -> LoopSource? {
        guard format(of: source.fileExtension) != nil else { return nil }
        let stem = baseName(source.name)
        let named = files.filter { $0.id != source.id && $0.folder == source.folder && baseName($0.name) == stem }
        return drawnExports.lazy.compactMap { kind in named.first { $0.fileExtension == kind } }.first
    }

    /// What the viewer says over a native CAD file: where the drawing shown comes from, or which export would show.
    static func note(for source: LoopSource, export: LoopSource?) -> String? {
        guard let format = format(of: source.fileExtension) else { return nil }
        if let export {
            return "Shown from \(export.name), saved beside it. Lasso can\u{2019}t open \(format.what) themselves."
        }
        return "Lasso can\u{2019}t open \(format.what). Save a \(format.export) copy beside it under the same name and it shows here."
    }

    private static func baseName(_ name: String) -> String {
        (name as NSString).deletingPathExtension.lowercased()
    }
}
