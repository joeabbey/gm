'use strict';

const { spawnSync } = require('child_process');
const blessed = require('blessed');

function fetchUsageData(command, args = []) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });

  if (result.error || result.status !== 0) {
    return null;
  }

  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    return null;
  }
}

function formatNumber(num) {
  if (num >= 1000000000) {
    return `{green-fg}{bold}${(num / 1000000000).toFixed(1)}B{/bold}{/green-fg}`;
  }
  if (num >= 1000000) {
    return `{bold}${(num / 1000000).toFixed(1)}M{/bold}`;
  }
  if (num >= 1000) {
    return `${(num / 1000).toFixed(1)}K`;
  }
  return `{gray-fg}${num.toString()}{/gray-fg}`;
}

function formatCost(cost) {
  return `$${cost.toFixed(2)}`;
}

function normalizeDate(date) {
  // Handle both "2025-10-02" and "Oct 02, 2025" formats
  // Parse YYYY-MM-DD format to avoid timezone issues
  const isoMatch = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    const parsed = new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
    return parsed.toLocaleDateString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric'
    });
  }

  // Try parsing other formats
  const parsed = new Date(date);
  if (!isNaN(parsed.getTime())) {
    return parsed.toLocaleDateString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric'
    });
  }
  return date;
}

function buildTableContent(claudeData, codexData) {
  const lines = [];
  const rows = [];

  // Collect all dates and combine data from both sources
  const dateMap = new Map();

  if (claudeData && claudeData.daily) {
    claudeData.daily.forEach(day => {
      const normalizedDate = normalizeDate(day.date);
      if (!dateMap.has(normalizedDate)) {
        dateMap.set(normalizedDate, []);
      }
      dateMap.get(normalizedDate).push({
        source: 'Claude',
        data: day,
        color: 'cyan-fg'
      });
    });
  }

  if (codexData && codexData.daily) {
    codexData.daily.forEach(day => {
      const normalizedDate = normalizeDate(day.date);
      if (!dateMap.has(normalizedDate)) {
        dateMap.set(normalizedDate, []);
      }
      dateMap.get(normalizedDate).push({
        source: 'Codex',
        data: day,
        color: 'magenta-fg'
      });
    });
  }

  // Sort dates and create rows with separate lines per model
  const sortedDates = Array.from(dateMap.keys()).sort((a, b) => {
    return new Date(a) - new Date(b);
  });

  sortedDates.forEach(date => {
    const entries = dateMap.get(date);
    let isFirstInDate = true;

    entries.forEach(entry => {
      const { source, data, color } = entry;
      let modelBreakdowns = [];

      if (source === 'Claude') {
        // Get per-model breakdowns
        if (data.modelBreakdowns && data.modelBreakdowns.length > 0) {
          modelBreakdowns = data.modelBreakdowns.map(mb => {
            let modelName = mb.modelName || '';
            // Shorten long model names
            if (modelName.includes('claude-sonnet-4-5')) modelName = 'sonnet-4.5';
            else if (modelName.includes('claude-sonnet-4')) modelName = 'sonnet-4';
            else if (modelName.includes('claude-sonnet-3-5')) modelName = 'sonnet-3.5';
            else if (modelName.includes('claude-opus')) modelName = 'opus';

            return {
              model: modelName,
              input: mb.inputTokens || 0,
              output: mb.outputTokens || 0,
              cacheRead: mb.cacheReadTokens || 0,
              cacheWrite: mb.cacheCreationTokens || 0,
              cost: mb.cost || 0
            };
          });
        }
      } else if (source === 'Codex') {
        // Get per-model breakdowns
        if (data.models) {
          modelBreakdowns = Object.entries(data.models).map(([modelName, modelData]) => {
            let shortName = modelName;
            // Shorten model names
            if (modelName.includes('gpt-5-codex')) shortName = 'gpt-5-codex';
            else if (modelName.includes('gpt-5')) shortName = 'gpt-5';
            else if (modelName.includes('gpt-4')) shortName = 'gpt-4';

            // ccusage v20 reports net inputTokens with cache broken out into
            // cacheReadTokens / cacheCreationTokens, matching the Claude shape.
            return {
              model: shortName,
              input: modelData.inputTokens || 0,
              output: modelData.outputTokens || 0,
              cacheRead: modelData.cacheReadTokens || 0,
              cacheWrite: modelData.cacheCreationTokens || 0,
              cost: 0 // Codex doesn't provide per-model cost, only total
            };
          });
        }
      }

      // If no model breakdowns, show one row with aggregate data.
      // Both Claude and Codex (ccusage v20) report net inputTokens with cache
      // broken out into cacheReadTokens / cacheCreationTokens; only the cost
      // field name differs (Claude: totalCost, Codex: costUSD).
      if (modelBreakdowns.length === 0) {
        modelBreakdowns = [{
          model: '',
          input: data.inputTokens || 0,
          output: data.outputTokens || 0,
          cacheRead: data.cacheReadTokens || 0,
          cacheWrite: data.cacheCreationTokens || 0,
          cost: source === 'Claude' ? (data.totalCost || 0) : (data.costUSD || 0)
        }];
      }

      // For Codex, calculate per-model cost as proportion of total cost
      if (source === 'Codex' && data.costUSD) {
        const totalTokens = modelBreakdowns.reduce((sum, mb) => sum + mb.input + mb.output, 0);
        modelBreakdowns.forEach(mb => {
          const modelTokens = mb.input + mb.output;
          mb.cost = totalTokens > 0 ? (data.costUSD * modelTokens / totalTokens) : 0;
        });
      }

      // Add rows for each model
      modelBreakdowns.forEach((breakdown, modelIdx) => {
        rows.push({
          date: isFirstInDate ? date : '',
          source: modelIdx === 0 ? source : '',
          model: breakdown.model,
          input: breakdown.input,
          output: breakdown.output,
          cacheRead: breakdown.cacheRead,
          cacheWrite: breakdown.cacheWrite,
          cost: breakdown.cost,
          sourceType: source,
          color: color
        });
        isFirstInDate = false;
      });
    });
  });

  // Calculate dynamic model column width
  let maxModelWidth = 5; // Minimum width for "Model" header
  rows.forEach(row => {
    if (row.model.length > maxModelWidth) {
      maxModelWidth = row.model.length;
    }
  });

  // Column widths
  const DATE_W = 12;
  const SOURCE_W = 6;
  const MODEL_W = maxModelWidth;
  const INPUT_W = 11;
  const OUTPUT_W = 11;
  const CREAD_W = 11;
  const CCREATE_W = 11;
  const TOTAL_W = 11;
  const COST_W = 9;

  // Helper to generate separator lines
  const genTopBorder = () =>
    '┌' + '─'.repeat(DATE_W + 2) + '┬' + '─'.repeat(SOURCE_W + 2) + '┬' + '─'.repeat(MODEL_W + 2) +
    '┬' + '─'.repeat(INPUT_W + 2) + '┬' + '─'.repeat(OUTPUT_W + 2) + '┬' + '─'.repeat(CREAD_W + 2) +
    '┬' + '─'.repeat(CCREATE_W + 2) + '┬' + '─'.repeat(TOTAL_W + 2) + '┬' + '─'.repeat(COST_W + 2) + '┐';

  const genMiddleBorder = () =>
    '├' + '─'.repeat(DATE_W + 2) + '┼' + '─'.repeat(SOURCE_W + 2) + '┼' + '─'.repeat(MODEL_W + 2) +
    '┼' + '─'.repeat(INPUT_W + 2) + '┼' + '─'.repeat(OUTPUT_W + 2) + '┼' + '─'.repeat(CREAD_W + 2) +
    '┼' + '─'.repeat(CCREATE_W + 2) + '┼' + '─'.repeat(TOTAL_W + 2) + '┼' + '─'.repeat(COST_W + 2) + '┤';

  const genBottomBorder = () =>
    '└' + '─'.repeat(DATE_W + 2) + '┴' + '─'.repeat(SOURCE_W + 2) + '┴' + '─'.repeat(MODEL_W + 2) +
    '┴' + '─'.repeat(INPUT_W + 2) + '┴' + '─'.repeat(OUTPUT_W + 2) + '┴' + '─'.repeat(CREAD_W + 2) +
    '┴' + '─'.repeat(CCREATE_W + 2) + '┴' + '─'.repeat(TOTAL_W + 2) + '┴' + '─'.repeat(COST_W + 2) + '┘';

  // Header
  lines.push(genTopBorder());
  lines.push('│ {bold}Date{/bold}         │ {bold}Source{/bold} │ {bold}Model{/bold}' + ' '.repeat(Math.max(0, MODEL_W - 5)) + ' │ {bold}Input{/bold}       │ {bold}Output{/bold}      │ {bold}CacheRead{/bold}   │ {bold}CacheCreate{/bold} │ {bold}Total{/bold}       │ {bold}Cost{/bold}      │');
  lines.push(genMiddleBorder());

  // Helper to calculate visible length (excluding tags)
  const getVisibleLength = (str) => str.replace(/\{[^}]+\}/g, '').length;

  // Helper to pad a string accounting for invisible tag characters
  const padWithTags = (str, width) => {
    const visibleLen = getVisibleLength(str);
    const padding = Math.max(0, width - visibleLen);
    return ' '.repeat(padding) + str;
  };

  // Data rows
  rows.forEach(row => {
    const { date, source, model, input, output, cacheRead, cacheWrite, cost, color } = row;

    const total = input + output + cacheRead + cacheWrite;

    const datePart = date.padEnd(DATE_W);
    const sourcePart = source.padEnd(SOURCE_W);
    const modelPart = model.padEnd(MODEL_W);
    const inputPart = padWithTags(formatNumber(input), INPUT_W);
    const outputPart = padWithTags(formatNumber(output), OUTPUT_W);
    const creadPart = padWithTags(formatNumber(cacheRead), CREAD_W);
    const ccreatePart = padWithTags(formatNumber(cacheWrite), CCREATE_W);
    const totalPart = padWithTags(formatNumber(total), TOTAL_W);
    const costPart = formatCost(cost).padStart(COST_W);

    const sourceDisplay = source ? `{${color}}${sourcePart}{/${color}}` : sourcePart;
    const modelDisplay = model ? `{${color}}${modelPart}{/${color}}` : modelPart;

    const line = `│ ${datePart} │ ${sourceDisplay} │ ${modelDisplay} │ ${inputPart} │ ${outputPart} │ ${creadPart} │ ${ccreatePart} │ ${totalPart} │ ${costPart} │`;
    lines.push(line);
  });

  // Totals separator
  lines.push(genMiddleBorder());

  // Totals rows
  if (claudeData && claudeData.totals) {
    const t = claudeData.totals;
    const total = (t.inputTokens || 0) + (t.outputTokens || 0) + (t.cacheReadTokens || 0) + (t.cacheCreationTokens || 0);
    const datePart = 'TOTAL'.padEnd(DATE_W);
    const sourcePart = 'Claude'.padEnd(SOURCE_W);
    const modelsPart = ''.padEnd(MODEL_W);
    const inputPart = padWithTags(formatNumber(t.inputTokens || 0), INPUT_W);
    const outputPart = padWithTags(formatNumber(t.outputTokens || 0), OUTPUT_W);
    const creadPart = padWithTags(formatNumber(t.cacheReadTokens || 0), CREAD_W);
    const ccreatePart = padWithTags(formatNumber(t.cacheCreationTokens || 0), CCREATE_W);
    const totalPart = padWithTags(formatNumber(total), TOTAL_W);
    const costPart = formatCost(t.totalCost || 0).padStart(COST_W);

    const line = `│ {yellow-fg}{bold}${datePart}{/bold}{/yellow-fg} │ {cyan-fg}{bold}${sourcePart}{/bold}{/cyan-fg} │ ${modelsPart} │ {bold}${inputPart}{/bold} │ {bold}${outputPart}{/bold} │ {bold}${creadPart}{/bold} │ {bold}${ccreatePart}{/bold} │ {bold}${totalPart}{/bold} │ {bold}${costPart}{/bold} │`;
    lines.push(line);
  }

  if (codexData && codexData.totals) {
    const t = codexData.totals;
    // ccusage v20: inputTokens is net; cache is in cacheReadTokens / cacheCreationTokens.
    const total = (t.inputTokens || 0) + (t.outputTokens || 0) + (t.cacheReadTokens || 0) + (t.cacheCreationTokens || 0);
    const datePart = (claudeData && claudeData.totals ? '' : 'TOTAL').padEnd(DATE_W);
    const sourcePart = 'Codex'.padEnd(SOURCE_W);
    const modelsPart = ''.padEnd(MODEL_W);
    const inputPart = padWithTags(formatNumber(t.inputTokens || 0), INPUT_W);
    const outputPart = padWithTags(formatNumber(t.outputTokens || 0), OUTPUT_W);
    const creadPart = padWithTags(formatNumber(t.cacheReadTokens || 0), CREAD_W);
    const ccreatePart = padWithTags(formatNumber(t.cacheCreationTokens || 0), CCREATE_W);
    const totalPart = padWithTags(formatNumber(total), TOTAL_W);
    const costPart = formatCost(t.costUSD || 0).padStart(COST_W);

    const dateTag = (claudeData && claudeData.totals) ? datePart : `{yellow-fg}{bold}${datePart}{/bold}{/yellow-fg}`;
    const line = `│ ${dateTag} │ {magenta-fg}{bold}${sourcePart}{/bold}{/magenta-fg} │ ${modelsPart} │ {bold}${inputPart}{/bold} │ {bold}${outputPart}{/bold} │ {bold}${creadPart}{/bold} │ {bold}${ccreatePart}{/bold} │ {bold}${totalPart}{/bold} │ {bold}${costPart}{/bold} │`;
    lines.push(line);
  }

  // Footer
  lines.push(genBottomBorder());

  return lines.join('\n');
}

function runUsageWatch(options = {}) {
  const interval = options.interval || 60;
  const since = options.since || null;

  // Create screen
  const screen = blessed.screen({
    smartCSR: true,
    title: 'AI Usage Monitor'
  });

  // Header box
  const header = blessed.box({
    top: 0,
    left: 0,
    width: '100%',
    height: 3,
    content: '',
    tags: true,
    border: {
      type: 'line'
    },
    style: {
      border: {
        fg: 'blue'
      }
    }
  });

  // Main content box
  const content = blessed.box({
    top: 3,
    left: 0,
    width: '100%',
    height: '100%-3',
    content: 'Loading...',
    tags: true,
    scrollable: true,
    alwaysScroll: true,
    scrollbar: {
      ch: ' ',
      track: {
        bg: 'gray'
      },
      style: {
        inverse: true
      }
    },
    keys: true,
    vi: true,
    mouse: true
  });

  screen.append(header);
  screen.append(content);

  // Quit handler
  screen.key(['escape', 'q', 'C-c'], () => {
    return process.exit(0);
  });

  // Scroll handlers
  screen.key(['up', 'k'], () => {
    content.scroll(-1);
    screen.render();
  });

  screen.key(['down', 'j'], () => {
    content.scroll(1);
    screen.render();
  });

  screen.key(['pageup'], () => {
    content.scroll(-content.height || -10);
    screen.render();
  });

  screen.key(['pagedown'], () => {
    content.scroll(content.height || 10);
    screen.render();
  });

  function updateDisplay() {
    const now = new Date().toLocaleString('en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });

    header.setContent(
      `{bold}AI Usage Monitor{/bold}\n` +
      `Last Update: ${now}  │  Refreshing every ${interval}s  │  Press {bold}q{/bold} to quit, {bold}↑↓{/bold} to scroll  │  Hold {bold}Option/Alt{/bold} to select text`
    );

    // ccusage v20 unified the codex reporter into the `ccusage` binary.
    // Use the per-agent subcommands so each column stays scoped to one agent
    // (bare `ccusage daily` now aggregates ALL detected agents).
    const claudeArgs = ['claude', 'daily', '--json'];
    const codexArgs = ['codex', 'daily', '--json'];

    if (since) {
      claudeArgs.push('--since', since);
      codexArgs.push('--since', since);
    }

    const claudeData = fetchUsageData('ccusage', claudeArgs);
    const codexData = fetchUsageData('ccusage', codexArgs);

    if (!claudeData && !codexData) {
      content.setContent('{red-fg}Error: Unable to fetch usage data from ccusage (claude/codex){/red-fg}');
    } else if (!claudeData) {
      content.setContent('{yellow-fg}Warning: Unable to fetch Claude usage data{/yellow-fg}\n\n' +
                        buildTableContent(null, codexData));
    } else if (!codexData) {
      content.setContent('{yellow-fg}Warning: Unable to fetch Codex usage data{/yellow-fg}\n\n' +
                        buildTableContent(claudeData, null));
    } else {
      content.setContent(buildTableContent(claudeData, codexData));
    }

    screen.render();
  }

  // Initial update
  updateDisplay();

  // Set up interval
  setInterval(updateDisplay, interval * 1000);

  // Render the screen
  screen.render();
}

module.exports = {
  runUsageWatch
};
