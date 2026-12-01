(function () {
  /**
   * Enhance any <table class="table" data-filterable> with per-column
   * filter dropdowns for header cells marked data-filter="true".
   */
  function enhance(table) {
    if (table.dataset.enhanced === '1') return;
    table.dataset.enhanced = '1';

    var tbody = table.querySelector('tbody');
    if (!tbody) return;
    var rows = Array.prototype.slice.call(tbody.querySelectorAll('tr'));

    var filterableCols = [];
    Array.prototype.forEach.call(table.querySelectorAll('thead th'), function (th, idx) {
      if (th.getAttribute('data-filter') !== 'true') return;
      var values = new Set();
      rows.forEach(function (tr) {
        var cell = tr.children[idx];
        if (!cell) return;
        var t = (cell.textContent || '').trim();
        if (t) values.add(t);
      });
      var sel = document.createElement('select');
      sel.className = 'col-filter';
      var optAll = document.createElement('option');
      optAll.value = '';
      optAll.textContent = 'All';
      sel.appendChild(optAll);
      Array.from(values).sort().forEach(function (v) {
        var opt = document.createElement('option');
        opt.value = v; opt.textContent = v;
        sel.appendChild(opt);
      });
      sel.addEventListener('change', apply);
      th.appendChild(sel);
      filterableCols.push({ idx: idx, sel: sel });
    });

    function apply() {
      rows.forEach(function (tr) {
        var show = true;
        for (var i = 0; i < filterableCols.length; i++) {
          var f = filterableCols[i];
          if (!f.sel.value) continue;
          var cell = tr.children[f.idx];
          var t = cell ? (cell.textContent || '').trim() : '';
          if (t !== f.sel.value) { show = false; break; }
        }
        tr.style.display = show ? '' : 'none';
      });
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('table.table[data-filterable]').forEach(enhance);
  });
})();