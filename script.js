const API_URL = "https://api.frankfurter.dev/v2";
const HISTORY_KEY = "project04-currency-history";

const fromCurrency = document.getElementById("from-currency");
const toCurrency = document.getElementById("to-currency");
const fromAmount = document.getElementById("from-amount");
const toAmount = document.getElementById("to-amount");
const fromCard = document.getElementById("from-card");
const toCard = document.getElementById("to-card");
const appStatus = document.getElementById("app-status");
const rateStatus = document.getElementById("rate-status");
const historyStatus = document.getElementById("history-status");
const historyList = document.getElementById("history-list");
const historyFile = document.getElementById("history-file");
const replaceHistoryButton = document.getElementById("replace-history-button");
const appendHistoryButton = document.getElementById("append-history-button");
const exportButton = document.getElementById("export-button");
const clearCacheButton = document.getElementById("clear-cache-button");

// Cache fetched rates so typing does not request the same data repeatedly.
const ratesByBase = new Map();
let historyEntries = [];
let activeSide = "from";
let pendingHistoryMode = "";
let conversionTimer;
let conversionRequest = 0;

function showStatus(element, message, isError = false) {
    element.textContent = message;
    element.classList.toggle("status--error", isError);
    element.classList.toggle("history-status--error", isError);
}

function isValidHistoryEntry(entry) {
    return entry !== null
        && typeof entry === "object"
        && Number.isFinite(entry.amountFrom)
        && entry.amountFrom >= 0
        && Number.isFinite(entry.amountTo)
        && entry.amountTo >= 0
        && Number.isFinite(entry.rate)
        && entry.rate > 0
        && /^[A-Z]{3}$/.test(entry.currencyFrom)
        && /^[A-Z]{3}$/.test(entry.currencyTo)
        && typeof entry.rateDate === "string"
        && typeof entry.createdAt === "string"
        && !Number.isNaN(Date.parse(entry.createdAt))
        && (entry.origin === undefined
            || entry.origin === "local"
            || entry.origin === "imported");
}

function sortHistoryByConversionDate(entries) {
    return [...entries].sort((first, second) =>
        Date.parse(first.createdAt) - Date.parse(second.createdAt)
    );
}

function loadHistory() {
    try {
        const savedHistory = localStorage.getItem(HISTORY_KEY);
        if (savedHistory === null) {
            return [];
        }

        const parsedHistory = JSON.parse(savedHistory);
        if (!Array.isArray(parsedHistory) || !parsedHistory.every(isValidHistoryEntry)) {
            throw new Error("Saved history has an unexpected format.");
        }

        const entriesWithOrigin = parsedHistory.map((entry) => ({
            ...entry,
            origin: entry.origin || "local"
        }));
        return sortHistoryByConversionDate(entriesWithOrigin);
    } catch (error) {
        showStatus(historyStatus, `Could not load saved history: ${error.message}`, true);
        return [];
    }
}

function saveHistory() {
    try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(historyEntries));
        showStatus(historyStatus, "History saved in this browser.");
        renderHistory();
        return true;
    } catch (error) {
        showStatus(historyStatus, `Could not save history: ${error.message}`, true);
        renderHistory();
        return false;
    }
}

function formatInputValue(amount) {
    const roundedAmount = Number(amount.toFixed(6));
    return String(roundedAmount);
}

function formatCurrency(amount, currencyCode) {
    return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: currencyCode,
        maximumFractionDigits: 4
    }).format(amount);
}

function setValueColors(rate) {
    fromCard.classList.remove("is-higher-value", "is-lower-value");
    toCard.classList.remove("is-higher-value", "is-lower-value");

    if (rate > 1) {
        fromCard.classList.add("is-higher-value");
        toCard.classList.add("is-lower-value");
    } else if (rate < 1) {
        fromCard.classList.add("is-lower-value");
        toCard.classList.add("is-higher-value");
    }
}

async function loadCurrencies() {
    const response = await fetch(`${API_URL}/currencies`);
    if (!response.ok) {
        throw new Error(`Currency list request failed (${response.status}).`);
    }

    const currencies = await response.json();
    if (!Array.isArray(currencies)) {
        throw new Error("The currency service returned an unexpected list.");
    }

    return currencies
        .filter((currency) => currency.type === "currency")
        .sort((first, second) => first.name.localeCompare(second.name));
}

function addCurrencyOptions(selectElement, currencies) {
    selectElement.replaceChildren();

    currencies.forEach((currency) => {
        const option = document.createElement("option");
        option.value = currency.iso_code;
        option.textContent = `${currency.iso_code} — ${currency.name}`;
        selectElement.appendChild(option);
    });
}

async function loadRatesForBase(baseCurrency) {
    if (ratesByBase.has(baseCurrency)) {
        return ratesByBase.get(baseCurrency);
    }

    const response = await fetch(
        `${API_URL}/rates?base=${encodeURIComponent(baseCurrency)}`
    );
    if (!response.ok) {
        throw new Error(`Rate request failed (${response.status}).`);
    }

    const rateRows = await response.json();
    if (!Array.isArray(rateRows)) {
        throw new Error("The rate service returned an unexpected response.");
    }

    const rates = new Map();
    rateRows.forEach((row) => {
        if (typeof row.quote === "string" && Number.isFinite(row.rate)) {
            rates.set(row.quote, { rate: row.rate, date: row.date });
        }
    });

    if (rates.size === 0) {
        throw new Error(`No rates are currently available for ${baseCurrency}.`);
    }

    ratesByBase.set(baseCurrency, rates);
    return rates;
}

async function getExchangeRate(baseCurrency, quoteCurrency) {
    if (baseCurrency === quoteCurrency) {
        return { rate: 1, date: new Date().toISOString().slice(0, 10) };
    }

    const rates = await loadRatesForBase(baseCurrency);
    const result = rates.get(quoteCurrency);
    if (!result) {
        throw new Error(`No current rate is available for ${baseCurrency} to ${quoteCurrency}.`);
    }

    return result;
}

function addHistoryEntry(entry) {
    historyEntries = sortHistoryByConversionDate([
        ...historyEntries,
        { ...entry, origin: "local" }
    ]);
    saveHistory();
}

async function convertAmount(side, requestNumber) {
    const enteredValue = side === "from" ? fromAmount.value : toAmount.value;
    const otherInput = side === "from" ? toAmount : fromAmount;

    if (enteredValue.trim() === "") {
        otherInput.value = "";
        showStatus(appStatus, "Enter an amount to see the conversion.");
        rateStatus.textContent = "Enter an amount to see the conversion.";
        return;
    }

    const amount = Number(enteredValue);
    if (!Number.isFinite(amount) || amount < 0) {
        otherInput.value = "";
        showStatus(appStatus, "Enter a valid amount greater than or equal to zero.", true);
        return;
    }

    const baseCurrency = fromCurrency.value;
    const quoteCurrency = toCurrency.value;
    if (!baseCurrency || !quoteCurrency) {
        showStatus(appStatus, "Choose both currencies before converting.", true);
        return;
    }

    showStatus(appStatus, "Getting the latest available reference rate...");

    try {
        const rateInfo = await getExchangeRate(baseCurrency, quoteCurrency);
        // Ignore a response if the user has changed the input while it was loading.
        if (requestNumber !== conversionRequest) {
            return;
        }

        // The API rate is from the left currency to the right; reverse input divides by it.
        const convertedAmount = side === "from"
            ? amount * rateInfo.rate
            : amount / rateInfo.rate;

        if (!Number.isFinite(convertedAmount)) {
            throw new Error("The converted amount is outside the supported numeric range.");
        }

        if (side === "from") {
            toAmount.value = formatInputValue(convertedAmount);
        } else {
            fromAmount.value = formatInputValue(convertedAmount);
        }

        const amountFromValue = Number(fromAmount.value);
        const amountToValue = Number(toAmount.value);
        setValueColors(rateInfo.rate);
        showStatus(appStatus, "Conversion complete.");
        rateStatus.textContent =
            `1 ${baseCurrency} = ${rateInfo.rate} ${quoteCurrency} (rate date: ${rateInfo.date})`;

        addHistoryEntry({
            amountFrom: amountFromValue,
            currencyFrom: baseCurrency,
            amountTo: amountToValue,
            currencyTo: quoteCurrency,
            rate: rateInfo.rate,
            rateDate: rateInfo.date,
            createdAt: new Date().toISOString()
        });
    } catch (error) {
        if (requestNumber !== conversionRequest) {
            return;
        }

        otherInput.value = "";
        showStatus(appStatus, `Conversion unavailable: ${error.message}`, true);
        rateStatus.textContent = "No conversion was recorded.";
    }
}

function scheduleConversion(side) {
    activeSide = side;
    conversionRequest += 1;
    const requestNumber = conversionRequest;
    clearTimeout(conversionTimer);
    conversionTimer = setTimeout(() => {
        convertAmount(side, requestNumber);
    }, 350);
}

function renderHistory() {
    historyList.replaceChildren();
    exportButton.disabled = historyEntries.length === 0;

    if (historyEntries.length === 0) {
        const emptyItem = document.createElement("li");
        emptyItem.textContent = "No conversions yet.";
        historyList.appendChild(emptyItem);
        return;
    }

    [...historyEntries].reverse().forEach((entry) => {
        const item = document.createElement("li");
        item.className = entry.origin === "imported"
            ? "history-item is-imported"
            : "history-item is-local";

        const details = document.createElement("div");
        const conversion = document.createElement("p");
        conversion.textContent =
            `${formatCurrency(entry.amountFrom, entry.currencyFrom)} → `
            + `${formatCurrency(entry.amountTo, entry.currencyTo)}`;

        const rateDetails = document.createElement("p");
        rateDetails.className = "history-detail";
        rateDetails.textContent =
            `Rate: 1 ${entry.currencyFrom} = ${entry.rate} ${entry.currencyTo}`
            + ` · Rate date: ${entry.rateDate}`;

        const timeDetails = document.createElement("p");
        timeDetails.className = "history-detail";
        timeDetails.textContent = new Date(entry.createdAt).toLocaleString();

        details.append(conversion, rateDetails, timeDetails);
        item.appendChild(details);
        historyList.appendChild(item);
    });
}

function selectDefaultCurrencies() {
    const fromDefault = [...fromCurrency.options].some((option) => option.value === "USD")
        ? "USD"
        : fromCurrency.options[0]?.value;
    const toDefault = [...toCurrency.options].some((option) => option.value === "TRY")
        ? "TRY"
        : toCurrency.options[1]?.value || toCurrency.options[0]?.value;

    fromCurrency.value = fromDefault;
    toCurrency.value = toDefault;
}

async function initializeConverter() {
    historyEntries = loadHistory();
    renderHistory();

    try {
        const currencies = await loadCurrencies();
        if (currencies.length < 2) {
            throw new Error("The currency service returned fewer than two currencies.");
        }

        addCurrencyOptions(fromCurrency, currencies);
        addCurrencyOptions(toCurrency, currencies);
        selectDefaultCurrencies();
        fromCurrency.disabled = false;
        toCurrency.disabled = false;
        fromAmount.disabled = false;
        toAmount.disabled = false;
        document.getElementById("swap-button").disabled = false;
        showStatus(appStatus, `${currencies.length} currencies available.`);
        rateStatus.textContent = "Rates are retrieved when you convert.";
    } catch (error) {
        showStatus(appStatus, `Could not load currencies: ${error.message}`, true);
        rateStatus.textContent = "Check your internet connection and reload the page.";
    }
}

function swapCurrencies() {
    const previousFromCurrency = fromCurrency.value;
    const previousFromAmount = fromAmount.value;
    fromCurrency.value = toCurrency.value;
    toCurrency.value = previousFromCurrency;
    fromAmount.value = toAmount.value;
    toAmount.value = previousFromAmount;
    scheduleConversion(activeSide === "from" ? "to" : "from");
}

function exportHistory() {
    if (historyEntries.length === 0) {
        showStatus(historyStatus, "There is no history to export.", true);
        return;
    }

    const file = new Blob([JSON.stringify(historyEntries, null, 2)], {
        type: "application/json"
    });
    const downloadUrl = URL.createObjectURL(file);
    const downloadLink = document.createElement("a");
    downloadLink.href = downloadUrl;
    downloadLink.download = "currency-conversion-history.json";
    document.body.appendChild(downloadLink);
    downloadLink.click();
    downloadLink.remove();
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
    showStatus(historyStatus, "History exported as JSON.");
}

function openHistoryFile(mode) {
    pendingHistoryMode = mode;
    historyFile.value = "";
    historyFile.click();
}

async function importHistory(mode) {
    const selectedFile = historyFile.files[0];
    if (!selectedFile) {
        return;
    }

    try {
        const importedData = JSON.parse(await selectedFile.text());
        if (!Array.isArray(importedData) || !importedData.every(isValidHistoryEntry)) {
            throw new Error("The file must contain an array of valid conversion records.");
        }

        const foreignEntries = importedData.map((entry) => ({
            ...entry,
            origin: "imported"
        }));

        if (mode === "replace") {
            historyEntries = sortHistoryByConversionDate(foreignEntries);
        } else {
            historyEntries = sortHistoryByConversionDate([
                ...historyEntries,
                ...foreignEntries
            ]);
        }

        if (saveHistory()) {
            const action = mode === "replace" ? "Replaced history with" : "Appended";
            showStatus(
                historyStatus,
                `${action} ${foreignEntries.length} imported conversions.`
            );
        }
    } catch (error) {
        showStatus(historyStatus, `Could not import history: ${error.message}`, true);
    } finally {
        historyFile.value = "";
    }
}

function clearCache() {
    conversionRequest += 1;
    clearTimeout(conversionTimer);
    ratesByBase.clear();
    historyEntries = [];
    renderHistory();

    try {
        localStorage.removeItem(HISTORY_KEY);
        showStatus(historyStatus, "Saved history and in-memory rate cache cleared.");
    } catch (error) {
        showStatus(historyStatus, `Could not clear saved history: ${error.message}`, true);
    }
    showStatus(appStatus, "Cache cleared. Your current amounts were not changed.");
}

fromAmount.addEventListener("input", () => scheduleConversion("from"));
toAmount.addEventListener("input", () => scheduleConversion("to"));
fromCurrency.addEventListener("change", () => scheduleConversion(activeSide));
toCurrency.addEventListener("change", () => scheduleConversion(activeSide));
document.getElementById("swap-button").addEventListener("click", swapCurrencies);
exportButton.addEventListener("click", exportHistory);
replaceHistoryButton.addEventListener("click", () => openHistoryFile("replace"));
appendHistoryButton.addEventListener("click", () => openHistoryFile("append"));
historyFile.addEventListener("change", () => {
    const mode = pendingHistoryMode;
    pendingHistoryMode = "";
    if (historyFile.files.length > 0 && mode) {
        importHistory(mode);
    }
});
clearCacheButton.addEventListener("click", clearCache);

initializeConverter();
