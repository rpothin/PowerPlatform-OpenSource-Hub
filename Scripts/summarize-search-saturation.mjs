export function summarizeSearchSaturation(saturatedSearches) {
  const lines = [
    "### Saturated repository searches",
    "",
    "Advisory: searches at their configured limit may have missed repositories.",
    ""
  ];

  if (saturatedSearches.length === 0) {
    lines.push("No searches reached their configured limit.", "");
  } else {
    lines.push("| Topic | Configured limit | Returned |", "| --- | ---: | ---: |");
    for (const { topic, searchLimit, returnedCount } of saturatedSearches) {
      const escapedTopic = topic.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("|", "&#124;");
      lines.push(`| ${escapedTopic} | ${searchLimit} | ${returnedCount} |`);
    }
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}
