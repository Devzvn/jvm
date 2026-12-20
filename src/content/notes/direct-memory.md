---
title: 直接内存与堆外内存
section: 运行时数据区
order: 21
description: NIO 缓冲区、文件映射和 FFM 的段都不在堆里，它们受谁管、怎么泄漏、怎么排查。
published: false
---

`-Xmx` 管的是堆。堆之外还有一大片内存：NIO 的直接缓冲区、内存映射文件、JIT 生成的代码、线程栈、本地库自己申请的空间。这些加起来经常比堆还大，而它们中的大部分**不受任何 `-X` 参数约束**。

本文基于 **JDK 25 LTS** 的 HotSpot。直接内存耗尽的报错文案与参数默认为本机 `java 17.0.17` 实测。

## 为什么要用堆外内存

三个理由，按重要性排：

**避免一次复制。** 从文件或网络读数据到堆内数组，内核要先写进堆外缓冲，再拷进堆；写出时反过来。直接缓冲区让内核直接读写同一块内存，省掉中间那次拷贝。这就是 NIO 的 `FileChannel.read(ByteBuffer)` 要求传 `DirectByteBuffer` 的原因。

![非直接缓冲区：内核缓冲与 JVM 堆之间多一次拷贝](/imgs/jvm/direct-memory/image-20240105110003672.png)

![直接缓冲区：内核直接读写同一块堆外内存](/imgs/jvm/direct-memory/image-20240105110817491.png)

**不受 GC 搬动。** 堆内对象会被复制算法搬来搬去，地址不稳定。要交给 native 代码长期持有的内存必须固定地址，堆外分配天然满足。

**不参与 GC 扫描。** 一块几百 MB 的缓存放在堆外，GC 不需要遍历它，停顿时间不受它影响。

代价是：**分配和释放比堆内慢，而且不受 GC 统一调度**。堆外内存的回收要靠显式释放或 `Cleaner` 回调，一旦漏了就是进程级泄漏，重启才能恢复。

![直接内存：不属于运行时数据区，是进程的本地内存](/imgs/jvm/direct-memory/image-20240105103718402.png)

![直接内存与堆、方法区并列的位置关系](/imgs/jvm/direct-memory/image-20240105103542769.png)

![常见 NIO 场景里直接内存的用量](/imgs/jvm/direct-memory/image-20240105103555649.png)

![直接内存的读写性能与堆内缓冲区对比](/imgs/jvm/direct-memory/image-20240105103617919.png)

![直接内存耗尽时的报错形态](/imgs/jvm/direct-memory/image-20240105103635522.png)

## 堆外内存不止直接缓冲区

“堆外”是一个位置概念，里面装着好几样东西，它们的记账方式完全不同：

| 堆外内容 | 受谁控制 | 是否算在 `MaxDirectMemorySize` 里 |
| --- | --- | --- |
| 直接缓冲区（`ByteBuffer.allocateDirect`） | `Bits.reserveMemory` 记账 | 是 |
| 元空间（类元数据） | `-XX:MaxMetaspaceSize` | 否 |
| 线程栈 | 线程数 × `-Xss` | 否 |
| JIT 代码缓存 | `-XX:ReservedCodeCacheSize` | 否 |
| FFM 的 `MemorySegment` | `Arena` 生命周期 | 否（走 `malloc`/`Unsafe`） |
| 本地库自己 `malloc` 的内存 | 库自己 | 否 |

只有第一行是被 Java 层记账、能在超限时抛 `OutOfMemoryError` 的。其余几样超出预算时，进程直接被操作系统杀掉（容器里是 OOM Killer），Java 日志里什么都没有。

这也说明“对象都在堆里”和“有堆外内存”两件事不冲突：**对象实例在堆里，而 native 缓冲区不是对象**——它是一段由 `DirectByteBuffer` 这个堆内小对象引用的本地内存。`DirectByteBuffer` 本身在堆里，几十字节；它指向的那块才是堆外。

## DirectByteBuffer 的分配与释放

`ByteBuffer.allocateDirect(n)` 走的是这条链路：

```text
ByteBuffer.allocateDirect
  → DirectByteBuffer 构造器
    → Bits.reserveMemory(size, cap)      // 记账，超限就抛 OOM
    → Unsafe.allocateMemory(size)        // 真正向 OS 要内存
    → Cleaner.register(this, Deallocator) // 注册回收回调
```

注意 `Bits.reserveMemory` 这一步：它在**分配之前**做记账，超过上限直接抛错，不会先分配再失败。

```java
List<ByteBuffer> list = new ArrayList<>();
while (true) list.add(ByteBuffer.allocateDirect(10 * 1024 * 1024));
```

<div class="run-result">
<p>运行结果</p>
<pre><code>-Xmx256m -XX:MaxDirectMemorySize=64m
allocated 6 x 10MB, then:
java.lang.OutOfMemoryError: Cannot reserve 10485760 bytes of direct buffer memory
(allocated: 62914560, limit: 67108864)</code></pre>
</div>

报错信息里直接给了已用量和上限：62,914,560 / 67,108,864，正好是 6 × 10MB 和 64MB。第 7 个 10MB 放不下，因为在 64MB 里只剩 4MB 余量。

这条文案值得记住，它和 `Java heap space`、`Metaspace` 是三种完全不同的故障，处理方向也不同。

![直接内存 OOM：已用量与上限都打在报错里](/imgs/jvm/direct-memory/image-20240105111034709.png)

![堆内对象小、堆外内存大，两者生命周期绑在一起](/imgs/jvm/direct-memory/image-20201026210714088.png)

![未释放的直接缓冲区在 NMT 里的样子](/imgs/jvm/direct-memory/image-20201026210855111.png)

## 默认上限等于最大堆

<div class="run-result">
<p>运行结果</p>
<pre><code>MaxDirectMemorySize = 0    {default}</code></pre>
</div>

`0` 不是“不限制”，而是“跟随 `-Xmx`”。也就是说：

```bash
java -Xmx4g ...        # 直接内存默认上限也是 4G
```

这一点常被误解成“堆外内存不受 `-Xmx` 管”。准确的说法是：**直接内存不占堆空间，但默认额度由 `-Xmx` 决定**。所以调大 `-Xmx` 会同时放宽两边的额度，调小则会同时收紧——把 `-Xmx` 从 8G 降到 2G，可能触发的是直接内存 OOM，而不是堆 OOM。

显式设置才独立：

```bash
java -Xmx2g -XX:MaxDirectMemorySize=512m ...
```

生产上建议显式设，理由和 `-Xmx` 一样：让预算可见。

## 释放依赖 Cleaner，所以依赖 GC

`DirectByteBuffer` 对象本身在堆里，很小（几十字节）；它引用的那块堆外内存很大。堆内对象被回收时，`Cleaner` 触发 `Deallocator.run()`，调用 `Unsafe.freeMemory` 释放。

问题在于：**堆内对象什么时候被回收，由 GC 决定**。如果堆很宽裕、一直不发生 GC，那些已经没人用的直接缓冲区就一直占着堆外内存。这就是“堆看起来很正常，RSS 却一直涨”的典型成因。

两种应对：

```java
// 1. 显式清理（依赖内部 API，不推荐在新代码里用）
//    ((DirectBuffer) buffer).cleaner().clean();

// 2. 用池化，别频繁分配
```

更好的做法是不依赖回收：需要确定性释放就用 FFM 的 `Arena`，或者自己维护缓冲池复用。

## 内存映射文件

`FileChannel.map` 返回 `MappedByteBuffer`，它把文件的一段映射进进程地址空间。这块内存既不在堆里，也不在直接内存的记账范围内。

```java
try (FileChannel ch = FileChannel.open(path, StandardOpenOption.READ)) {
    MappedByteBuffer buf = ch.map(FileChannel.MapMode.READ_ONLY, 0, ch.size());
    // buf 直接读，不经过 read 系统调用
}
```

两个注意点：

- 映射的释放同样依赖 `Cleaner`，而且**在 Windows 上文件被映射期间无法删除或重命名**。这是很多“文件删不掉”问题的来源。
- 映射大小受进程地址空间限制。64 位系统上通常不是问题，但映射几百个 GB 的文件仍然会失败。

## FFM：确定性释放

JDK 22 起（JEP 454），`Arena` 提供了不依赖 GC 的释放方式：

```java
try (Arena arena = Arena.ofConfined()) {
    MemorySegment seg = arena.allocate(1024 * 1024);
    // 使用 seg
}   // 离开作用域立即释放
```

`Arena.ofConfined()` 的所有权限定在当前线程，关闭时立刻归还内存；`Arena.ofAuto()` 则交给 GC，行为和 `DirectByteBuffer` 类似；`Arena.ofShared()` 允许多线程访问，同样在 `close()` 时释放。

这类分配不经过 `Bits.reserveMemory`，所以**不受 `-XX:MaxDirectMemorySize` 约束**。它统计在 NMT 的 `other` 或 `malloc` 分类里，超了就是进程被 OOM Killer 干掉，没有 Java 层的异常。

## 怎么知道堆外用掉了多少

HotSpot 自带 Native Memory Tracking：

```bash
java -XX:NativeMemoryTracking=summary -jar app.jar
jcmd <pid> VM.native_memory summary
```

输出按类别拆分：`Java Heap`、`Class`、`Thread`、`Code`、`GC`、`Compiler`、`Internal`、`Other`、`Symbol`、`Native Memory Tracking`。其中：

- `Thread` 是线程栈总和（线程数 × `-Xss`）。
- `Code` 是 JIT 代码缓存。
- `Class` 是元空间。
- 直接缓冲区和 FFM 分配通常落在 `Other` 里。

NMT 自身有 5%~10% 的内存和性能开销，生产上一般只在排查期间开，或者用 `detail` 级别短时间采样。

还有一条更轻的路：`pmap` / `jcmd <pid> VM.info` 看进程 RSS，配合 `/proc/<pid>/smaps` 定位大块匿名映射。容器里则是 `container_memory_working_set_bytes` 减掉堆的部分。

## 预算表

一台跑 Java 服务的机器，内存大致这样分：

| 部分 | 典型占比 | 受什么控制 |
| --- | --- | --- |
| 堆 | 50%~70% | `-Xmx` |
| 元空间 | 1%~5% | `-XX:MaxMetaspaceSize` |
| 线程栈 | 1%~10% | 线程数 × `-Xss` |
| 代码缓存 | 1%~3% | `-XX:ReservedCodeCacheSize` |
| 直接内存 | 0%~30% | `-XX:MaxDirectMemorySize` |
| GC 自身结构 | 1%~5% | 收集器与堆大小 |
| 本地库 | 不定 | 不受控 |

把这张表和容器 limit 对一遍，能解释大部分“为什么容器被 OOM Killer 杀了但 Java 没报 OOM”。Java 的 OOM 只在它自己记账的那部分超限时抛；堆外超了，操作系统直接杀进程，日志里什么都没有。

## 一条实用建议

直接内存的问题几乎都出在“分配频率高 + 释放不确定”这个组合上。两个方向：

- **降频**：用池化缓冲（Netty 的 `PooledByteBufAllocator` 就是干这个的），避免每次请求都 `allocateDirect`。
- **确定性**：能用 `Arena` 就用 `Arena`，作用域结束即释放，不把释放时机交给 GC。

如果两样都做不到，至少要显式设 `-XX:MaxDirectMemorySize`，让它在可控范围内失败，而不是让整个进程被系统杀掉。
