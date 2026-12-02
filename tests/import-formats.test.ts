/** Moving-day file formats: dates written day-first or month-first, and Arabic CSV encodings. */
import { describe, expect, it } from "vitest";
import { decodeCsv } from "@/lib/files/read-csv";
import { ambiguousExample, dateOrderOf, isoDate } from "@/lib/patients/import";

describe("date order", () => {
  it("reads a date day-first unless told month-first", () => {
    expect(isoDate("05/03/2027")).toBe("2027-03-05");
    expect(isoDate("05/03/2027", "mdy")).toBe("2027-05-03");
    expect(isoDate("2027-03-05", "mdy")).toBe("2027-03-05"); // ISO is never ambiguous
    expect(isoDate("13/05/2027", "mdy")).toBeNull();
  });

  it("knows the order when a date proves it, asks when none does", () => {
    expect(dateOrderOf(["05/03/2027", "25/03/2027"])).toBe("dmy");
    expect(dateOrderOf(["05/03/2027", "03/25/2027"])).toBe("mdy");
    expect(dateOrderOf(["05/03/2027", "01/01/2027"])).toBe("ask");
    expect(dateOrderOf(["2027-03-05", ""])).toBe("none");
    expect(ambiguousExample(["2027-03-05", "01/01/2027", "05/03/2027"])).toBe("05/03/2027");
  });
});

describe("CSV encodings", () => {
  it("reads Excel's CSV UTF-8 (with its BOM)", () => {
    const bytes = new TextEncoder().encode("﻿name\nمحمد");
    expect(decodeCsv(bytes)).toBe("name\nمحمد");
  });

  it("reads plain CSV from Arabic Windows (code page 1256) without question marks", () => {
    const bytes = new Uint8Array([110, 97, 109, 101, 10, 227, 205, 227, 207]);
    expect(decodeCsv(bytes)).toBe("name\nمحمد");
  });
});
