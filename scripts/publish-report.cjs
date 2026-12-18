// Local helper for the report writer. No network or credentials required.
const fs = require("node:fs");
const path = require("node:path");
const { validReport, isReportDate } = require("../js/reports.js");
const dir = path.resolve(__dirname, "../reports");
const file = name => path.join(dir, name + ".json");
const read = name => JSON.parse(fs.readFileSync(file(name), "utf8"));
const encode = data => JSON.stringify(data, null, 2) + "\n";
const report = JSON.parse(fs.readFileSync(0, "utf8"));
if (!validReport(report)) throw Error("Invalid report: see reports/schema.json");
if (/bearer\s+\S+|(?:password|비밀번호|api[_ -]?key|access[_ -]?token|authorization)\s*[:=]|eyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN .*PRIVATE KEY/i.test(encode(report))) {
  throw Error("Potential credential detected. Do not publish.");
}
const dates = fs.readdirSync(dir).filter(name => name.endsWith(".json"))
  .map(name => name.slice(0, -5)).filter(isReportDate);
const index = read("index");
if (!Array.isArray(index) || !index.every(date => dates.includes(date))) throw Error("Check missing archives");
const previous = read("latest");
if (previous !== null && (!validReport(previous) || !dates.includes(previous.date))) throw Error("Check latest archive");
for (const date of dates) {
  const item = read(date);
  if (!validReport(item) || item.date !== date) throw Error("Invalid archive: " + date);
}
if (dates.includes(report.date)) {
  if (encode(read(report.date)) !== encode(report)) throw Error("Archive already exists; refusing overwrite");
} else {
  fs.writeFileSync(file(report.date), encode(report), {flag:"wx"});
  dates.push(report.date);
}
dates.sort().reverse();
fs.writeFileSync(file("latest"), encode(read(dates[0])));
fs.writeFileSync(file("index"), encode(dates));
console.log("Prepared report:", report.date, "Latest:", dates[0]);
