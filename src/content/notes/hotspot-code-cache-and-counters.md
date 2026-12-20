---
title: 热点探测：方法计数器、回边与 CodeCache
section: 执行引擎
order: 26
description: JIT 凭什么决定编译谁、编译产物放在哪、-Xint/-Xcomp/-Xmixed 的区别，以及怎么读 PrintCompilation 的输出。
published: false
---

上一组讲完了"解释器为什么不能删"。接下来要回答它对面那个问题：**既然不能全编译，那编译谁？** JVM 不能靠人工标注哪些方法重要，只能靠运行时的统计数据自己判断。这套判断机制叫热点探测。

本文基于 **JDK 25 LTS** 的 HotSpot。阈值、CodeCache 分区与编译日志均取自本机 `java 17.0.17`（Windows x64，默认分层编译开启）。

## 编译谁：两类热点代码

JIT 编译器不是按类编译，也不是按文件编译，而是按**执行的频率**决定。需要被编译为本地代码的字节码，称为**热点代码**。

两类代码会被认定为热点：

- **被多次调用的方法**。整个方法体都是热的。
- **方法体内部循环次数较多的循环体**。方法本身可能只调用一次，但循环体执行了几百万次。

第二种情况有一个麻烦：方法已经进入栈帧开始执行了，这时才判定循环体是热的，怎么替换？答案是在**栈上**完成替换，叫 **OSR（On Stack Replacement）编译**。虚拟机把整个方法编译好，然后把当前栈帧里的执行状态搬进编译后的版本，从循环的入口继续跑。

一个方法究竟要被调用多少次、一个循环究竟要执行多少轮才算热点？需要一个明确的阈值，这个阈值靠**热点探测功能**给出。HotSpot 采用的是**基于计数器的热点探测**：为每个方法建立两个计数器，方法调用计数器（Invocation Counter）和回边计数器（Back Edge Counter）。

- 方法调用计数器统计方法的调用次数；
- 回边计数器统计循环体执行的循环次数。

## 方法调用计数器

当一个方法被调用时，先检查它是否已有被 JIT 编译过的版本：

1. 已有编译版本 → 优先执行编译后的本地代码，计数不再增加。
2. 没有编译版本 → 调用计数器加 1，然后判断**方法调用计数器与回边计数器之和**是否超过阈值。
3. 超过阈值 → 向即时编译器提交该方法的编译请求。

![方法调用计数器的流程：先查已编译版本，再计数，再判断阈值，超阈值提交编译](/imgs/jvm/execution-engine/v2-d6d11e40b16dca8b2ec9dc12df0f1db0_720w.jpg)

阈值是多少？原稿给的是传统答案：**Client 模式下 1500 次，Server 模式下 10000 次**，可以通过 `-XX:CompileThreshold` 设定。

这个答案在分层编译成为默认之后就不准确了。本机 `-XX:+PrintFlagsFinal` 打出来的相关阈值：

<div class="run-result">
<p>运行结果</p>
<pre><code>intx CompileThreshold           = 10000  {pd product} {default}
intx Tier3InvocationThreshold   = 200    {product}    {default}
intx Tier3CompileThreshold      = 2000   {product}    {default}
intx Tier3BackEdgeThreshold     = 60000  {product}    {default}
intx Tier4InvocationThreshold   = 5000   {product}    {default}
intx Tier4CompileThreshold      = 15000  {product}    {default}
intx Tier4BackEdgeThreshold     = 40000  {product}    {default}
bool TieredCompilation          = true   {pd product} {default}</code></pre>
</div>

分层编译下，决定"什么时候编译"的是 `Tier3*` 和 `Tier4*` 这两组参数，`CompileThreshold` 只在关闭分层编译时才起作用。实测可以验证这一点：把 `-XX:CompileThreshold` 从默认值降到 100，`isPrime` 的编译时刻完全没有变化：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -XX:CompileThreshold=100 -XX:+PrintCompilation PrimeTest
     33   70       3       PrimeTest::isPrime (36 bytes)
     33   71       4       PrimeTest::isPrime (36 bytes)</code></pre>
</div>

与不加参数时的日志一致（同样在 33~34ms 内从 tier 3 升到 tier 4）。**调这个参数看不到效果，不是因为它没生效，而是因为分层编译根本不读它。**

## 热点衰减

如果不做任何设置，方法调用计数器统计的并不是方法被调用的绝对次数，而是一个相对的执行频率，即**一段时间之内方法被调用的次数**。

当超过一定的时间限度，如果方法的调用次数仍然不足以让它提交给即时编译器编译，那么这个方法的调用计数器就会被**减少一半**。这个过程称为方法调用计数器**热度的衰减**（Counter Decay），这段时间称为该方法的**半衰周期**（Counter Half Life Time）。

衰减这件事在虚拟机进行垃圾收集时顺便完成。它解决的是一个现实问题：一个应用启动时调用了某个方法一万次，之后再也没调用过，如果按绝对次数统计，这个方法会被误判为热点。按频率统计，它的热度会随时间衰减，最终回到冷代码。

两个相关参数：

- `-XX:-UseCounterDecay`：关闭热度衰减，让计数器统计绝对次数。只要系统运行时间足够长，绝大部分方法都会被编译成本地代码——代价是编译队列会越来越长。
- `-XX:CounterHalfLifeTime`：设置半衰周期，单位是秒。

需要说明的是，后一个参数在 JDK 17 的 `PrintFlagsFinal` 里已经查不到（`-XX:+UnlockDiagnosticVMOptions` 下也没有）。分层编译把这套逻辑拆进了 Tier3/Tier4 的阈值里，旧参数只在非分层模式下有意义。**看到老文章里调 `CounterHalfLifeTime`，先确认它讲的是不是分层编译之前的版本。**

## 回边计数器与 OSR

回边计数器统计一个方法中**循环体代码执行的次数**。在字节码中遇到控制流向后跳转的指令，称为"回边"（Back Edge）。建立回边计数器的目的很直接：触发 OSR 编译。

![回边计数器：遇到回边先查已编译版本，再计数，超过阈值提交 OSR 请求](/imgs/jvm/execution-engine/v2-ba9e64f3a42d69772190bf47c356b021_720w.jpg)

流程和方法调用计数器几乎一样，差别在两处：

- 计数发生在**回边指令**处，而不是方法入口；
- 超过阈值后提交的是 **OSR 编译请求**，编译完成后要把当前栈帧替换掉，从循环入口继续执行。

这一点用 `-XX:+PrintCompilation` 能直接看到。带 `%` 的行就是 OSR 编译：

<div class="run-result">
<p>运行结果</p>
<pre><code>     34   73 %     4       PrimeTest::isPrime @ 9 (36 bytes)
     37   75 %     3       PrimeTest::testPrimeNumber @ 4 (38 bytes)
     39   77 %     4       PrimeTest::testPrimeNumber @ 4 (38 bytes)</code></pre>
</div>

`@ 9` 和 `@ 4` 是字节码偏移，表示"从这个位置开始替换"。`isPrime` 的循环从偏移 9 开始，`testPrimeNumber` 的循环从偏移 4 开始——正好是各自 `for` 语句里比较指令的位置。

## 编译产物放在哪：CodeCache 不在元空间

原稿这里有一句话需要更正：**"编译后的机器码存在 code cache 中，而 code cache 存在于方法区中，具体来说是在本地内存的元空间中。"**

CodeCache 不在元空间里。它是 HotSpot 单独管理的一块**本地内存**，和元空间并列，有独立的容量和独立的回收策略。用 `-XX:+PrintCodeCache` 能看到它的实际布局：

<div class="run-result">
<p>运行结果</p>
<pre><code>CodeHeap 'non-profiled nmethods': size=119168Kb used=17Kb max_used=17Kb free=119150Kb
CodeHeap 'profiled nmethods':     size=119104Kb used=81Kb max_used=81Kb free=119022Kb
CodeHeap 'non-nmethods':          size=  7488Kb used=2161Kb max_used=2161Kb free=5327Kb
 total_blobs=358 nmethods=67 adapters=202
 compilation: enabled</code></pre>
</div>

三段的用途不同：

| 区段 | 放什么 | 默认大小 |
| --- | --- | --- |
| `profiled nmethods` | C1 编译的、带 profile 的代码（tier 1~3） | 约 120MB |
| `non-profiled nmethods` | C2 编译的、不带 profile 的代码（tier 4） | 约 120MB |
| `non-nmethods` | 解释器模板、适配器、运行时桩代码 | 约 7MB |

总预算是 `ReservedCodeCacheSize`，本机默认 240MB。`-Xint` 下编译被完全禁用，这时 `PrintCodeCache` 会明确写出来：

<div class="run-result">
<p>运行结果</p>
<pre><code> total_blobs=237 nmethods=0 adapters=202
 compilation: disabled (interpreter mode)</code></pre>
</div>

`nmethods=0`——一条编译方法都没有。这是"解释器模式下 JIT 不工作"最直接的证据。

CodeCache 满了会怎样？不会 OOM，也不会崩，而是**JIT 停止编译**并打印 `CodeCache is full. Compiler has been disabled`，应用退回解释执行，性能断崖式下跌。所以线上看到这个日志，处理方向是调大 `ReservedCodeCacheSize` 或排查代码缓存泄漏（大量动态生成类会持续产生新方法）。

一个版本细节：JDK 26 把 `-Xmaxjitcodesize` 标记为废弃，替代品是 `-XX:ReservedCodeCacheSize`。用旧参数启动会看到废弃警告，行为仍然是设置 CodeCache 上限。

## 怎么读编译日志

`-XX:+PrintCompilation` 的输出每一列都有含义。取一行：

<div class="run-result">
<p>运行结果</p>
<pre><code>     34   73 %     4       PrimeTest::isPrime @ 9 (36 bytes)</code></pre>
</div>

| 列 | 含义 | 本例 |
| --- | --- | --- |
| 1 | 虚拟机启动后的毫秒数 | 34ms |
| 2 | 编译任务编号 | 73 |
| 3 | 属性标记 | `%` 表示 OSR |
| 4 | 编译层级 | tier 4（C2） |
| 5 | 方法名（`@ 偏移` 表示 OSR 位置） | `PrimeTest::isPrime @ 9` |
| 6 | 编译后的代码大小 | 36 字节 |

常见的属性标记：

- `%`：OSR 编译，栈上替换。
- `s`：方法是 `synchronized`。
- `!`：方法带异常处理器。
- `b`：编译被阻塞，应用线程在等编译完成。
- `n`：native 方法包装器，不是真正的 Java 方法。
- `made not entrant`：这个编译版本已作废，新调用不再进入，栈上已有的等返回后退出。

`made not entrant` 在实测里出现得很频繁：

<div class="run-result">
<p>运行结果</p>
<pre><code>     34   71       3       PrimeTest::isPrime (36 bytes)   made not entrant
     34   72       4       PrimeTest::isPrime (36 bytes)   made not entrant</code></pre>
</div>

同一个方法在 34ms 内先被 C1 编译（tier 3），紧接着被 C2 重编（tier 4），C1 版本立即退役。这不是错误，是分层编译的正常节奏：**先用便宜的方式跑起来，再用贵的方式跑得快**。

## 三种执行模式

缺省情况下 HotSpot 采用解释器与即时编译器并存的架构。也可以通过参数显式指定：

- **`-Xint`**：完全采用解释器模式执行程序。
- **`-Xcomp`**：完全采用即时编译器模式执行程序。如果即时编译出现问题，解释器会介入执行。
- **`-Xmixed`**：解释器 + 即时编译器的混合模式共同执行（默认）。

![三种模式的启动横幅：interpreted mode、compiled mode、mixed mode](/imgs/jvm/execution-engine/image-20201028211417273.png)

横幅最后那个词就是模式的直接体现。原稿在同一台机器上跑 `IntCompTest` 得到的三组数字：

![纯编译器模式：950ms](/imgs/jvm/execution-engine/image-20201028211537320.png)

![混合模式：936ms](/imgs/jvm/execution-engine/image-20201028211628928.png)

混合模式比纯编译略快（936 对 950），因为纯编译要先把启动路径全部编译完。这个差距在小负载上不明显，负载一大就会拉开，本机 2000 万次的测试是 8703ms 对 11912ms。

还有两个现在会踩坑的地方：

**`-client` 已经没用了。** 原稿写"`-client` 指定使用 C1 编译器"，这在 JDK 8 及以前成立。JDK 9 移除了 32 位 client VM 之后，`-client` 只是被忽略：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ java -client -version
java version "17.0.17" 2025-10-21 LTS
Java HotSpot(TM) 64-Bit Server VM (build 17.0.17+8-LTS-360, mixed mode, sharing)</code></pre>
</div>

没有警告，也没有切换到 C1，仍然是 `mixed mode`。要真的只用 C1，今天的写法是 `-XX:TieredStopAtLevel=1`（只到 tier 1）。实测这个参数下，`isPrime` 只出现 tier 1 记录，不会升到 C2：

<div class="run-result">
<p>运行结果</p>
<pre><code>     32   76       1       PrimeTest::isPrime (36 bytes)
     35   77 %     1       PrimeTest::testPrimeNumber @ 4 (38 bytes)</code></pre>
</div>

**`-Xcomp` 不保证更快。** 它编译所有方法，包括只执行一次的。启动阶段白付编译成本，短命进程（命令行工具、批处理脚本）用它会明显变慢。

### 这个差别在线上意味着什么

原稿记录过一个真实故障，值得单独说一遍：**热机状态能承受的负载大于冷机状态**。

某次分批发布，发布平台按批数切流。正常应该分 8 批以上，每批不超过集群的 1/8，结果误填成 2 批。第一批（1/2 的机器）启动后，JVM 还在解释执行阶段——热点代码没统计出来，JIT 一次都没编译——流量立刻按热机容量切了过来。这半数机器撑不住，全部宕机，流量又压到剩下那半数上，连锁失败。

故障的根因不是容量估算错了，而是**容量估算用的基准是热机**。一个跑了几天、热点方法全被 C2 编译过的 JVM，和一个刚启动 10 秒、全在解释执行的 JVM，吞吐可能差几倍。发布、扩容、重启之后的短时间内，机器不是"同一台机器"。

所以分批发布的意义不只是"出错时只影响一部分"，还包括**给新实例留出预热时间**。容器环境下更要注意：每次扩缩容都是全新的 JVM，冷启动阶段的承载能力必须按解释执行估算，或者用 JDK 25 的 AOT cache 把预热成本提前到构建阶段（见下一篇）。

## 结论

- 热点代码有两类：多次调用的方法、循环次数多的循环体。后者靠 OSR 在栈上替换。
- 方法调用计数器判断阈值时，用的是调用计数器与回边计数器之和，不是单看一个。
- 分层编译之后，真正的阈值是 `Tier3*` / `Tier4*`，`-XX:CompileThreshold` 不再决定编译时机。
- 热度衰减把"绝对次数"换成"一段时间内的频率"，避免启动期的调用被永久记成热点。
- CodeCache 是独立的本地内存，分三段管理，不在元空间里。默认 240MB，满了 JIT 停止编译。
- `PrintCompilation` 里 `%` 是 OSR，`made not entrant` 是版本退役，都不是异常。
- `-client` 从 JDK 9 起被忽略，替代写法是 `-XX:TieredStopAtLevel=1`。
