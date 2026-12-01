/**
 * Minimal, zero-dependency WebAssembly binary module assembler.
 * Supports i32, i64, v128 (128-bit SIMD), linear memory, structured control flow,
 * and deterministic emission for high-throughput cryptographic kernels.
 */

export const enum WasmType {
  I32 = 0x7f,
  I64 = 0x7e,
  V128 = 0x7b,
  VOID = 0x40,
}

class ByteWriter {
  private buf: number[] = [];

  u8(v: number): this {
    this.buf.push(v & 0xff);
    return this;
  }

  bytes(arr: ArrayLike<number>): this {
    for (let i = 0; i < arr.length; i++) {
      this.buf.push(arr[i] & 0xff);
    }
    return this;
  }

  u32(v: number): this {
    let x = v >>> 0;
    while (true) {
      const b = x & 0x7f;
      x >>>= 7;
      if (x === 0) {
        this.buf.push(b);
        break;
      }
      this.buf.push(b | 0x80);
    }
    return this;
  }

  i32(v: number): this {
    let x = v | 0;
    while (true) {
      const b = x & 0x7f;
      x >>= 7;
      const done = (x === 0 && (b & 0x40) === 0) || (x === -1 && (b & 0x40) !== 0);
      this.buf.push(done ? b : b | 0x80);
      if (done) break;
    }
    return this;
  }

  i64(v: bigint): this {
    let x = BigInt.asIntN(64, v);
    while (true) {
      const b = Number(x & 0x7fn);
      x >>= 7n;
      const done = (x === 0n && (b & 0x40) === 0) || (x === -1n && (b & 0x40) !== 0);
      this.buf.push(done ? b : b | 0x80);
      if (done) break;
    }
    return this;
  }

  str(s: string): this {
    const enc = new TextEncoder().encode(s);
    this.u32(enc.length);
    return this.bytes(enc);
  }

  section(id: number, bodyFn: (w: ByteWriter) => void): this {
    const body = new ByteWriter();
    bodyFn(body);
    this.u8(id);
    this.u32(body.buf.length);
    return this.bytes(body.buf);
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

export class FuncBody {
  private readonly code = new ByteWriter();
  private readonly locals: { count: number; type: WasmType }[] = [];
  private nextLocalIndex: number;

  constructor(paramCount: number) {
    this.nextLocalIndex = paramCount;
  }

  addLocal(type: WasmType): number {
    const idx = this.nextLocalIndex++;
    const last = this.locals[this.locals.length - 1];
    if (last && last.type === type) {
      last.count++;
    } else {
      this.locals.push({ count: 1, type });
    }
    return idx;
  }

  addLocals(count: number, type: WasmType): number[] {
    const start = this.nextLocalIndex;
    this.nextLocalIndex += count;
    const last = this.locals[this.locals.length - 1];
    if (last && last.type === type) {
      last.count += count;
    } else if (count > 0) {
      this.locals.push({ count, type });
    }
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(start + i);
    return out;
  }

  op(opcode: number): this {
    this.code.u8(opcode);
    return this;
  }

  simd(subOpcode: number): this {
    this.code.u8(0xfd).u32(subOpcode);
    return this;
  }

  // Control flow
  unreachable(): this { return this.op(0x00); }
  block(type: WasmType = WasmType.VOID): this { this.op(0x02); this.code.u8(type); return this; }
  loop(type: WasmType = WasmType.VOID): this { this.op(0x03); this.code.u8(type); return this; }
  if_(type: WasmType = WasmType.VOID): this { this.op(0x04); this.code.u8(type); return this; }
  else_(): this { return this.op(0x05); }
  end(): this { return this.op(0x0b); }
  br(depth: number): this { this.op(0x0c); this.code.u32(depth); return this; }
  brIf(depth: number): this { this.op(0x0d); this.code.u32(depth); return this; }
  return_(): this { return this.op(0x0f); }
  call(fnIdx: number): this { this.op(0x10); this.code.u32(fnIdx); return this; }
  drop(): this { return this.op(0x1a); }
  select(): this { return this.op(0x1b); }

  // Locals
  get(idx: number): this { this.op(0x20); this.code.u32(idx); return this; }
  set(idx: number): this { this.op(0x21); this.code.u32(idx); return this; }
  tee(idx: number): this { this.op(0x22); this.code.u32(idx); return this; }

  // Memory
  private mem(opcode: number, align: number, offset: number): this {
    this.op(opcode);
    this.code.u32(align).u32(offset);
    return this;
  }

  i32Load(offset = 0, align = 2): this { return this.mem(0x28, align, offset); }
  i64Load(offset = 0, align = 3): this { return this.mem(0x29, align, offset); }
  i32Load8U(offset = 0, align = 0): this { return this.mem(0x2d, align, offset); }
  i64Load32U(offset = 0, align = 2): this { return this.mem(0x35, align, offset); }
  i32Store(offset = 0, align = 2): this { return this.mem(0x36, align, offset); }
  i64Store(offset = 0, align = 3): this { return this.mem(0x37, align, offset); }
  i32Store8(offset = 0, align = 0): this { return this.mem(0x3a, align, offset); }
  i64Store32(offset = 0, align = 2): this { return this.mem(0x3e, align, offset); }

  // Constants
  i32Const(v: number): this { this.op(0x41); this.code.i32(v); return this; }
  i64Const(v: bigint | number): this {
    this.op(0x42);
    this.code.i64(typeof v === 'bigint' ? v : BigInt(v));
    return this;
  }

  // i32 ops
  i32Eqz(): this { return this.op(0x45); }
  i32Eq(): this { return this.op(0x46); }
  i32Ne(): this { return this.op(0x47); }
  i32LtS(): this { return this.op(0x48); }
  i32LtU(): this { return this.op(0x49); }
  i32GtS(): this { return this.op(0x4a); }
  i32GtU(): this { return this.op(0x4b); }
  i32LeS(): this { return this.op(0x4c); }
  i32LeU(): this { return this.op(0x4d); }
  i32GeS(): this { return this.op(0x4e); }
  i32GeU(): this { return this.op(0x4f); }
  i32Add(): this { return this.op(0x6a); }
  i32Sub(): this { return this.op(0x6b); }
  i32Mul(): this { return this.op(0x6c); }
  i32And(): this { return this.op(0x71); }
  i32Or(): this { return this.op(0x72); }
  i32Xor(): this { return this.op(0x73); }
  i32Shl(): this { return this.op(0x74); }
  i32ShrS(): this { return this.op(0x75); }
  i32ShrU(): this { return this.op(0x76); }
  i32Rotl(): this { return this.op(0x77); }
  i32Rotr(): this { return this.op(0x78); }

  // i64 ops
  i64Eqz(): this { return this.op(0x50); }
  i64Eq(): this { return this.op(0x51); }
  i64Ne(): this { return this.op(0x52); }
  i64LtU(): this { return this.op(0x54); }
  i64GtU(): this { return this.op(0x56); }
  i64GeU(): this { return this.op(0x5a); }
  i64Add(): this { return this.op(0x7c); }
  i64Sub(): this { return this.op(0x7d); }
  i64Mul(): this { return this.op(0x7e); }
  i64And(): this { return this.op(0x83); }
  i64Or(): this { return this.op(0x84); }
  i64Xor(): this { return this.op(0x85); }
  i64Shl(): this { return this.op(0x86); }
  i64ShrU(): this { return this.op(0x88); }
  i32WrapI64(): this { return this.op(0xa7); }
  i64ExtendI32U(): this { return this.op(0xad); }

  // SIMD v128 ops
  v128Load(offset = 0, align = 4): this {
    this.simd(0x00);
    this.code.u32(align).u32(offset);
    return this;
  }
  v128Store(offset = 0, align = 4): this {
    this.simd(0x0b);
    this.code.u32(align).u32(offset);
    return this;
  }
  v128ConstI32x4(a: number, b: number, c: number, d: number): this {
    this.simd(0x0c);
    const emit32 = (x: number) => {
      this.code.u8(x & 0xff).u8((x >>> 8) & 0xff).u8((x >>> 16) & 0xff).u8((x >>> 24) & 0xff);
    };
    emit32(a);
    emit32(b);
    emit32(c);
    emit32(d);
    return this;
  }
  i32x4Splat(): this { return this.simd(0x11); }
  i32x4ExtractLane(lane: number): this { this.simd(0x1b); this.code.u8(lane); return this; }
  i32x4ReplaceLane(lane: number): this { this.simd(0x1c); this.code.u8(lane); return this; }
  i32x4Eq(): this { return this.simd(0x37); }
  v128Not(): this { return this.simd(0x4d); }
  v128And(): this { return this.simd(0x4e); }
  v128AndNot(): this { return this.simd(0x4f); }
  v128Or(): this { return this.simd(0x50); }
  v128Xor(): this { return this.simd(0x51); }
  v128Bitselect(): this { return this.simd(0x52); }
  v128AnyTrue(): this { return this.simd(0x53); }
  i32x4Bitmask(): this { return this.simd(0xa4); }
  i32x4Shl(): this { return this.simd(0xab); }
  i32x4ShrU(): this { return this.simd(0xad); }
  i32x4Add(): this { return this.simd(0xae); }
  i32x4Sub(): this { return this.simd(0xb1); }

  // Helper: encode function body bytes
  encode(): Uint8Array {
    const out = new ByteWriter();
    out.u32(this.locals.length);
    for (const l of this.locals) {
      out.u32(l.count).u8(l.type);
    }
    out.bytes(this.code.toUint8Array());
    out.u8(0x0b); // function end
    return out.toUint8Array();
  }
}

interface DefinedFunc {
  params: WasmType[];
  results: WasmType[];
  exportName?: string;
  builder: (f: FuncBody) => void;
}

export class WasmModuleBuilder {
  private readonly funcs: DefinedFunc[] = [];
  private memoryPages = 1;

  setMemoryPages(pages: number): void {
    this.memoryPages = Math.max(1, pages);
  }

  defineFunction(
    params: WasmType[],
    results: WasmType[],
    builder: (f: FuncBody) => void,
    exportName?: string
  ): number {
    const idx = this.funcs.length;
    this.funcs.push({ params, results, exportName, builder });
    return idx;
  }

  build(): Uint8Array {
    const types: { params: WasmType[]; results: WasmType[] }[] = [];
    const funcTypeIndices: number[] = [];

    for (const fn of this.funcs) {
      let typeIdx = types.findIndex(
        (t) =>
          t.params.length === fn.params.length &&
          t.results.length === fn.results.length &&
          t.params.every((p, i) => p === fn.params[i]) &&
          t.results.every((r, i) => r === fn.results[i])
      );
      if (typeIdx === -1) {
        typeIdx = types.length;
        types.push({ params: fn.params, results: fn.results });
      }
      funcTypeIndices.push(typeIdx);
    }

    const out = new ByteWriter();
    // WASM magic + version 1
    out.bytes([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

    // 1: Type section
    out.section(1, (w) => {
      w.u32(types.length);
      for (const t of types) {
        w.u8(0x60);
        w.u32(t.params.length);
        for (const p of t.params) w.u8(p);
        w.u32(t.results.length);
        for (const r of t.results) w.u8(r);
      }
    });

    // 3: Function section
    out.section(3, (w) => {
      w.u32(funcTypeIndices.length);
      for (const idx of funcTypeIndices) w.u32(idx);
    });

    // 5: Memory section
    out.section(5, (w) => {
      w.u32(1).u8(0x00).u32(this.memoryPages);
    });

    // 7: Export section (memory + exported functions)
    const exportedFuncs = this.funcs
      .map((fn, idx) => ({ name: fn.exportName, idx }))
      .filter((e): e is { name: string; idx: number } => Boolean(e.name));

    out.section(7, (w) => {
      w.u32(1 + exportedFuncs.length);
      w.str('mem').u8(0x02).u32(0);
      for (const e of exportedFuncs) {
        w.str(e.name).u8(0x00).u32(e.idx);
      }
    });

    // 10: Code section
    const encodedBodies = this.funcs.map((fn) => {
      const fb = new FuncBody(fn.params.length);
      fn.builder(fb);
      return fb.encode();
    });

    out.section(10, (w) => {
      w.u32(encodedBodies.length);
      for (const body of encodedBodies) {
        w.u32(body.length).bytes(body);
      }
    });

    return out.toUint8Array();
  }
}
