(() => {
  const table = document.querySelector("#payroll-table");
  const tbody = table?.querySelector("tbody");
  if (!table || !tbody) return;

  const searchInput = document.querySelector("#payroll-search");
  const statusFilter = document.querySelector("#payroll-status-filter");
  const emptyRow = document.querySelector("#payroll-empty");

  const peso = (value) => `₱${Number(value).toLocaleString("en-PH")}`;
  const dataRows = () => Array.from(tbody.querySelectorAll("tr[data-status]"));

  function updateSummary() {
    let paidTotal = 0;
    let pendingTotal = 0;
    let paidCount = 0;
    let pendingCount = 0;
    const totals = { base: 0, allowance: 0, deduction: 0, net: 0 };

    dataRows().forEach((row) => {
      const net = Number(row.dataset.net) || 0;
      totals.base += Number(row.dataset.base) || 0;
      totals.allowance += Number(row.dataset.allowance) || 0;
      totals.deduction += Number(row.dataset.deduction) || 0;
      totals.net += net;

      if (row.dataset.status === "paid") {
        paidTotal += net;
        paidCount += 1;
      } else {
        pendingTotal += net;
        pendingCount += 1;
      }
    });

    const count = dataRows().length;
    document.querySelector("#stat-total").textContent = peso(totals.net);
    document.querySelector("#stat-paid").textContent = peso(paidTotal);
    document.querySelector("#stat-pending").textContent = peso(pendingTotal);
    document.querySelector("#stat-average").textContent = peso(count ? Math.round(totals.net / count) : 0);
    document.querySelector("#stat-total-note").textContent = `${count} drivers · Jul 21–31`;
    document.querySelector("#stat-paid-note").textContent = `${paidCount} drivers settled`;
    document.querySelector("#stat-pending-note").textContent = `${pendingCount} drivers awaiting payout`;
    document.querySelector("#total-base").textContent = peso(totals.base);
    document.querySelector("#total-allowance").textContent = peso(totals.allowance);
    document.querySelector("#total-deduction").textContent = peso(totals.deduction);
    document.querySelector("#total-net").textContent = peso(totals.net);
  }

  function applyFilters() {
    const term = (searchInput?.value || "").trim().toLowerCase();
    const status = statusFilter?.value || "all";
    let visible = 0;

    dataRows().forEach((row) => {
      const matchesTerm = row.textContent.toLowerCase().includes(term);
      const matchesStatus = status === "all" || row.dataset.status === status;
      const show = matchesTerm && matchesStatus;
      row.style.display = show ? "" : "none";
      if (show) visible += 1;
    });

    if (emptyRow) emptyRow.hidden = visible > 0;
  }

  function markPaid(row) {
    row.dataset.status = "paid";

    const badge = row.querySelector(".status-badge");
    if (badge) {
      badge.textContent = "Paid";
      badge.className = "badge success status-badge";
    }

    const button = row.querySelector("[data-pay]");
    if (button) {
      const settled = document.createElement("span");
      settled.className = "muted-action";
      settled.textContent = "Settled";
      button.replaceWith(settled);
    }

    updateSummary();
    applyFilters();
  }

  tbody.addEventListener("click", (event) => {
    const button = event.target.closest("[data-pay]");
    if (!button) return;
    const row = button.closest("tr");
    if (row) markPaid(row);
  });

  searchInput?.addEventListener("input", applyFilters);
  statusFilter?.addEventListener("change", applyFilters);

  document.querySelector("#export-payroll")?.addEventListener("click", () => {
    const headers = [
      "Driver",
      "Employee ID",
      "Trips",
      "Distance (km)",
      "Hours",
      "Base Pay",
      "Allowance",
      "Deductions",
      "Net Pay",
      "Status",
    ];
    const escape = (value) => `"${String(value).replace(/"/g, '""')}"`;
    const lines = [headers.map(escape).join(",")];

    dataRows().forEach((row) => {
      const cells = row.children;
      const values = [
        cells[0].textContent.trim(),
        cells[1].textContent.trim(),
        row.dataset.trips,
        row.dataset.distance,
        row.dataset.hours,
        row.dataset.base,
        row.dataset.allowance,
        row.dataset.deduction,
        row.dataset.net,
        row.dataset.status === "paid" ? "Paid" : "Pending",
      ];
      lines.push(values.map(escape).join(","));
    });

    const blob = new Blob([`\uFEFF${lines.join("\n")}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "driver-payroll-jul-2025.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  });

  updateSummary();
  applyFilters();
})();
