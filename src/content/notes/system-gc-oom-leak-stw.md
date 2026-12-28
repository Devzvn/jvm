---
title: System.gc、内存溢出、内存泄漏与 STW
section: 垃圾回收
order: 29
description: System.gc() 到底做了什么、OOM 与泄漏的分界、STW 为什么躲不掉，以及并行和并发在 GC 语境下的不同含义。
published: true
---

上一组讲清了"回收什么"。这一篇处理几个天天被混用的词：`System.gc()`、OOM、内存泄漏、STW、并行、并发。它们在面试和故障复盘里出现的频率最高，也最容易被含糊过去。

本文基于 **JDK 25 LTS** 的 HotSpot。`LocalVarGC` 与 `SystemGCTest` 的实测取自本机 `java 17.0.17`（Windows x64，G1，`-Xmx64m`）；`DisableExplicitGC` 的对照跑在同一台机器的默认堆上。

## System.gc()：一个"建议"

默认情况下，通过 `System.gc()` 或 `Runtime.getRuntime().gc()` 的调用，**会显式触发 Full GC**，同时对老年代和新生代进行回收，尝试释放被丢弃对象占用的内存。

实测能直接看到这一点。日志里那行 `Pause Full (System.gc())` 就是它：

<div class="run-result">
<p>运行结果</p>
<pre><code>[0.123s][info][gc] GC(0) Pause Full (System.gc()) 12M-&gt;11M(44M) 0.954ms</code></pre>
</div>

但 `System.gc()` 附带一个免责声明：**无法保证对垃圾收集器的调用立即生效**。JVM 实现者可以通过它来"决定"GC 行为，规范不要求它一定触发、也不要求它触发的是哪一种回收。

一般情况下，垃圾回收应该自动进行，**无须手动触发，否则就太麻烦了**。特殊情况下，比如编写性能基准、需要在两轮测量之间把堆清干净，可以调用它。

### 关掉显式 GC

`-XX:+DisableExplicitGC` 让虚拟机忽略所有 `System.gc()` 调用。本机默认是 `false`。打开之后，上面那行 `Pause Full (System.gc())` 不再出现：

```java
public class ExplicitGC {
    public static void main(String[] args) {
        byte[] buf = new byte[8 * 1024 * 1024];
        buf = null;
        System.gc();
        System.out.println("after System.gc");
    }
}
```

```bash
java -Xlog:gc ExplicitGC
java -Xlog:gc -XX:+DisableExplicitGC ExplicitGC
```

默认参数下，日志里能看到这次 Full GC：

<div class="run-result">
<p>运行结果</p>
<pre><code>[0.005s][info][gc] Using G1
[0.032s][info][gc] GC(0) Pause Full (System.gc()) 14M-&gt;0M(16M) 1.910ms
after System.gc</code></pre>
</div>

加上 `-XX:+DisableExplicitGC` 之后，同一段程序只剩收集器启动那一行，`System.gc()` 变成空操作：

<div class="run-result">
<p>运行结果</p>
<pre><code>[0.005s][info][gc] Using G1
after System.gc</code></pre>
</div>

这个开关看起来省掉了 Full GC，代价也具体：

- 代码里主动调用的 `System.gc()` 全部失效，包括性能基准里用来清堆的那一次。
- 下文会提到，`java.nio.Bits.reserveMemory()` 在直接内存不够时会调用 `System.gc()`，指望回收掉已经没人用的直接缓冲区。显式 GC 被关掉之后，这条退路也没了，更容易看到 `OutOfMemoryError: Direct buffer memory`。
- 使用 RMI 的进程里，只要本地还持有远程引用，分布式垃圾回收就会按 `sun.rmi.dgc.client.gcInterval` 请求一次本地堆检查。JDK 6 起默认间隔是 3600000 毫秒，也就是一小时；JDK 5 及以前是一分钟。它走的也是 `System.gc()`。日志里如果每隔一小时出现一次 `Pause Full (System.gc())`，先查是不是 RMI。只想拉长间隔，改这个属性；`-XX:+DisableExplicitGC` 会把应用自己的 `System.gc()` 一起关掉。

Oracle 的 JDK 25 GC 调优文档里仍写着这个间隔"默认一分钟"，那是从旧文档留下来的句子。OpenJDK 25 的 `sun.rmi.transport.DGCClient` 里，默认值是 3600000。

### 一个例子：finalize 会不会被调用

```java
public class SystemGCTest {
    public static void main(String[] args) {
        new SystemGCTest();
        // 提醒 JVM 的垃圾回收器进行回收，但不保证马上执行
        System.gc();
    }

    @Override
    protected void finalize() throws Throwable {
        System.out.println("SystemGCTest 执行了 finalize 方法");
    }
}
```

![去掉 System.runFinalization() 时，某些运行看不到 finalize 的输出](/imgs/jvm/gc-concepts/image-20240109111247836.png)

原稿的运行结果里有时看不到 `finalize()` 的输出——这就是"不保证"的具体表现。加上 `System.runFinalization()` 之后，会强制调用失去引用对象的 `finalize()`：

![调用 System.runFinalization() 后，finalize 的输出稳定出现](/imgs/jvm/gc-concepts/image-20240109111335288.png)

本机 JDK 17 上单独跑 `System.gc()`，三次都打印了 `finalize`。差别来自 finalizer 线程的调度时机，不是语义变了：**`System.gc()` 负责把对象判定为可回收，`finalize()` 由 Finalizer 线程异步调用，中间隔着一次线程调度**。

`finalize()` 本身在 JDK 18 起已被弃用（JEP 421），JDK 25 仍默认启用但会警告，可以用 `--finalization=disabled` 关闭。新代码不要依赖它。

## 一个更隐蔽的现象：引用还留在局部变量表里

原稿用一个 `LocalVarGC` 演示了"对象已经不用了，但 GC 回收不掉"：

```java
public void localvarGC1() {
    byte[] buffer = new byte[10 * 1024 * 1024];
    System.gc();
}

public void localvarGC2() {
    byte[] buffer = new byte[10 * 1024 * 1024];
    buffer = null;
    System.gc();
}

public void localvarGC3() {
    {
        byte[] buffer = new byte[10 * 1024 * 1024];
    }
    System.gc();
}

public void localvarGC4() {
    {
        byte[] buffer = new byte[10 * 1024 * 1024];
    }
    int value = 10;
    System.gc();
}
```

跑 `-Xmx64m -Xlog:gc`，四次的回收结果不一样：

| 方法 | 写法差别 | GC 日志 | 10MB 数组 |
| --- | --- | --- | --- |
| `localvarGC1` | 数组赋给局部变量后直接 GC | `12M->11M(44M)` | 没被回收 |
| `localvarGC2` | 赋 `null` 后 GC | `13M->0M(8M)` | 被回收 |
| `localvarGC3` | 花括号出了作用域后 GC | `12M->11M(44M)` | 没被回收 |
| `localvarGC4` | 出了作用域，再定义 `int value` | `12M->0M(8M)` | 被回收 |

第 3 行是最反直觉的：`buffer` 明明已经出了作用域，编译器也不允许再访问它，为什么回收不掉？

因为**局部变量表的大小在编译期就定好了，槽位不会因为出了作用域就清空**。`buffer` 占着 1 号槽，GC 枚举根节点时仍然会把它当成一个引用，于是那个 10MB 数组仍然是可达的。第 4 行之所以能回收，是因为后面定义的 `value` 复用了同一个槽位，把旧引用覆盖掉了。

这解释了两件事：

- **"对象没用了"和"对象不可达"是两件事**。前者是程序员的判断，后者是 GC 的判断。
- **局部变量表也是 GC Roots 的一部分**。所以第 30 篇讲安全点时，线程必须在安全点停下来，才能保证这张表在这段时间里不变。

## 内存溢出

内存溢出（OutOfMemoryError）比内存泄漏更容易理解，但同样是程序崩溃的罪魁祸首之一。

由于 GC 一直在发展，一般情况下，除非应用占用内存的增长速度非常快、垃圾回收已经跟不上消耗速度，否则不太容易出现 OOM。大多数情况下，GC 会进行各个年龄段的回收，实在不行就放大招，来一次独占式的 Full GC，回收大量内存供应用继续使用。

Javadoc 对 `OutOfMemoryError` 的解释是：**没有空闲内存，并且垃圾收集器也无法提供更多内存**。

"没有空闲内存"说明 JVM 的堆内存不够，原因有两个：

- **堆内存设置不够**。可能本身存在内存泄漏，也可能是堆大小不合理——要处理的数据量不小，却没显式指定堆大小，或者指定得偏小。可以用 `-Xms`、`-Xmx` 调整。
- **代码中创建了大量大对象，并且长时间不能被回收**（存在被引用）。

方法区也有一份历史：

| 版本 | 报错文案 | 原因 |
| --- | --- | --- |
| JDK 7 及以前 | `java.lang.OutOfMemoryError: PermGen space` | 永久代大小有限，且 JVM 对永久代回收不积极；动态生成大量类型、intern 字符串缓存过多都会触发 |
| JDK 8 起 | `java.lang.OutOfMemoryError: Metaspace` | 元空间改用本地内存，宽松得多，但仍有上限（默认无上限，受物理内存约束） |
| 任意版本 | `java.lang.OutOfMemoryError: Direct buffer memory` | 直接内存不足 |

这里有一层容易忽略的含义：**在抛出 OOM 之前，通常垃圾收集器会被触发，尽其所能清理空间**。

- 引用机制分析中，JVM 会尝试回收**软引用指向的对象**。
- `java.nio.Bits.reserveMemory()` 里能看到 `System.gc()` 被调用，以清理空间。

但也不是任何情况下都会触发：

- 分配一个超大对象（比如超过堆最大值的数组）时，JVM 能判断出垃圾收集解决不了这个问题，直接抛 `OutOfMemoryError`。

## 内存泄漏

内存泄漏（Memory Leak，也叫"存储渗漏"）有严格和宽泛两种说法：

- **严格定义**：对象不会再被程序用到，但 GC 又不能回收它们。
- **宽泛用法**：一些不太好的实践或疏忽，导致对象的生命周期变得很长，甚至导致 OOM。

![可达、不可达，以及"忘了断开引用"造成的泄漏](/imgs/jvm/gc-concepts/v2-365385744b880a07feb359313917860f_720w.jpg)

图的右下角标着 **Forgotten Reference → Memory Leak**：那些对象从 GC Roots 出发仍然可达，所以被归进 Reachable，但它们实际上已经没用了。GC 只能回收左边的 Non reachable objects，对右边这批无能为力。

泄漏不会立刻让程序崩溃，但可用内存会被逐步蚕食，直至耗尽，最终 OOM。注意这里的"存储空间"指的是虚拟内存，不是物理内存。

两个典型来源：

- **单例模式**。单例的生命周期和应用一样长，如果它持有外部对象的引用，这个外部对象就永远不能回收。
- **未关闭的资源**。数据库连接 `dataSource.getConnection()`、Socket、IO 连接必须手动 `close()`，否则不能被回收。

判断泄漏的关键不是"对象有没有被引用"，而是"这个引用还有没有业务意义"。一个静态 `Map` 缓存如果只增不删，从 GC 角度看完全合法，从内存角度看就是泄漏。

## Stop the World

Stop-The-World（STW）指 GC 事件发生过程中产生的应用停顿。**停顿发生时整个应用线程都会被暂停，没有任何响应**，像卡死一样。

为什么必须停？因为可达性分析要枚举根节点（GC Roots）：

- 分析工作必须在一个能确保一致性的快照中进行。
- 一致性指整个分析期间，整个执行系统看起来像被冻结在某个时间点上。
- **如果分析过程中对象引用关系还在不断变化，分析结果的准确性无法保证**。

被 STW 中断的线程会在 GC 完成后恢复。频繁中断会让用户感觉像网速不够时看电影卡带，所以要尽量减少 STW。

两个必须记住的事实：

- **STW 和采用哪款 GC 无关**，所有 GC 都有这个事件。哪怕是 G1 也不能完全避免，只能说收集器越来越优秀，暂停时间越来越短。
- **STW 是 JVM 在后台自动发起和自动完成的**，在用户不可见的情况下把工作线程全部停掉。

开发中不要用 `System.gc()`，它会导致 STW。上一节实测那行 `Pause Full (System.gc())` 背后就是一次全堆停顿。

## 并行与并发

### 并发

在操作系统中，并发指一个时间段内几个程序都处于已启动到运行完毕之间，且都在同一个处理器上运行。

并发不是真正意义上的"同时进行"，只是 CPU 把一个时间段划分成几个时间片段，在这几个区间之间来回切换。因为切换足够快，只要时间间隔处理得当，用户就会感觉多个程序在同时进行。

![并发：单 CPU，多任务交替，一段时间内都在推进](/imgs/jvm/gc-concepts/v2-7ead19966490e0ac3296e44d4c7ad315_720w-1605453375971.jpg)

### 并行

当系统有一个以上 CPU 时，一个 CPU 执行一个进程的同时，另一个 CPU 可以执行另一个进程，两个进程互不抢占 CPU 资源，可以同时进行，这就是并行。

决定并行能力的不是 CPU 的数量，而是**核心数量**：一个 CPU 多核也可以并行。并行适合科学计算、后台处理等弱交互场景。

![并行：多核同时执行，真正的同时](/imgs/jvm/gc-concepts/v2-664fe93648c5472e9d40af2a7d317068_720w-1605453380777.jpg)

### 对比

| | 并发 | 并行 |
| --- | --- | --- |
| 时间维度 | 同一时间段内同时发生 | 同一时间点上同时发生 |
| 是否抢资源 | 互相抢占 | 互不抢占 |
| 硬件前提 | 单核即可 | 多核（或多 CPU） |
| 本质 | 快速切换造成的"看起来同时" | 真正的同时 |

只有在多 CPU 或多核的情况下才会发生并行。否则看似同时发生的事情，其实都是并发。

### 垃圾回收语境下的并行与并发

这两个词在 GC 里有专门含义，和操作系统里的定义不完全一样：

**并行（Parallel）**：多条垃圾收集线程并行工作，但此时**用户线程仍处于等待状态**。例如 ParNew、Parallel Scavenge、Parallel Old。

**串行（Serial）**：相对并行而言，单线程执行。内存不够时程序暂停，启动 GC 线程回收，回收完再恢复程序线程。例如 Serial、Serial Old。

![GC 并行：多条 GC 线程一起干，用户线程全部停着等](/imgs/jvm/gc-concepts/v2-de2328200670b989c9b4ce8a66fa0de2_720w-1605453386231.jpg)

**并发（Concurrent）**：用户线程与垃圾收集线程**同时执行**（不一定是并行的，可能交替执行），GC 线程工作时不会停顿用户程序。例如 CMS、G1。

![GC 并发：GC 线程和用户线程同时推进，只有少数阶段需要停顿](/imgs/jvm/gc-concepts/v2-91689bf344654f07293dd9974d17b011_720w-1605453392671.jpg)

注意"并行"和"并发"在 GC 语境下描述的是**两条不同的轴**：并行说的是 GC 线程有几个，并发说的是 GC 线程和用户线程能不能同时跑。一款收集器可以既并行又并发（G1 的并发标记阶段就是多线程 + 与用户线程同时），也可以只并行不并发（Parallel 系列，全程 STW）。

## 结论

- `System.gc()` 会触发一次 Full GC，但规范不保证；生产代码不应该依赖它，它会带来全堆 STW。`-XX:+DisableExplicitGC` 会让它变成空操作，同时也会关掉 NIO 在直接内存不够时借助它做的那次回收。
- `finalize()` 由 Finalizer 线程异步调用，`System.gc()` 只负责把对象判成可回收；JDK 18 起已弃用。
- 出了作用域的对象未必可回收——局部变量表的槽位还在，引用就还在。槽位被复用后才会断开。
- OOM 是"没有空闲内存且 GC 也给不出"，泄漏是"该回收却没回收"，两者不是同义词。
- STW 躲不掉，因为可达性分析必须在一个引用关系不变的快照上进行。
- GC 语境下，并行说的是 GC 线程数，并发说的是 GC 与用户线程能否同时运行，两者是独立的轴。
