# Importer fixtures

Every file here is synthetic test data invented for this repository. None is a real SimBrief
export, MSFS export, or navigation data. Waypoint names, coordinates, and cycle numbers are
placeholders. The airport ICAO codes are real so that the routes are Australian.

| File | Method | Route |
| --- | --- | --- |
| `simbrief-ofp.synthetic.json` | SimBrief OFP, JSON | YSSY to YMML, alternate YMAV |
| `simbrief-ofp.synthetic.xml` | SimBrief OFP, XML (same route as the JSON) | YSSY to YMML, alternate YMAV |
| `route-ymml-yscb.synthetic.pln` | MSFS .PLN | YMML to YSCB |
| `manual-ypad-ypph.synthetic.json` | Manual airports | YPAD to YPPH, alternates YPKG and YPJT |
