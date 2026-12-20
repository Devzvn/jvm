---
title: 安全点、安全区域与四种引用
section: 垃圾回收
order: 30
description: 线程在哪才能停下来配合 GC、Sleep 中的线程怎么办，以及强软弱虚四种引用各自的回收时机和用法。
published: false
---

上一篇解释了"为什么必须 STW"。但"停下来"这件事比想象中麻烦：线程不能在任意一条指令处停，正在 sleep 的线程甚至没法响应停止请求。这一篇讲 JVM 怎么解决这两个问题，以及引用强度如何改变回收时机。

本文基于 **JDK 25 LTS** 的 HotSpot。引用行为的实测取自本机 `java 17.0.17`（Windows x64，G1）。

## 安全点

程序执行时并非在所有地方都能停顿下来开始 GC，只有在特定位置才能停，这些位置称为**安全点（SafePoint）**。

SafePoint 的选择很关键：**太少可能导致 GC 等待的时间太长，太频繁可能导致运行时的性能问题**。大部分指令的执行时间都非常短暂，所以通常按"是否具有让程序长时间执行的特征"来选。典型的安全点：

- **方法调用**（`invoke*`）
- **循环跳转**（回边）
- **异常跳转**

这三类位置的共同点是"边界清晰"：执行到这里时，栈帧和局部变量表的状态是确定的，GC 能准确读到所有引用。

### 线程怎么跑到安全点

GC 发生时，怎么让所有线程都跑到最近的安全点停下来？两种设计：

**抢先式中断**：首先中断所有线程，如果还有线程不在安全点，就恢复线程，让它跑到安全点。**目前没有虚拟机采用这种方案**——恢复再中断的代价太大，且实现复杂。

**主动式中断**：设置一个中断标志，各个线程运行到 SafePoint 时主动轮询这个标志，如果为真，就把自己挂起。HotSpot 用的是这种方案。

轮询要付出代价：每个安全点都要插一小段检查代码。计数循环（counted loop）是否插入轮询由 `-XX:+UseCountedLoopSafepoints` 控制，本机 JDK 17 默认 **true**。关掉它能省一点循环开销，代价是这类"跑很久也不调用方法"的循环没有轮询点，GC 想停就停不下来——线上表现为 `Total time for which application threads were stopped` 偶尔冒出几百毫秒。

这也是为什么一个长时间不调用任何方法的死循环，仍然能被 GC 停下来：**循环回边本身就是安全点**，前提是没把轮询关掉。

## 安全区域

SafePoint 机制保证了程序执行时，不太长的时间内就会遇到可进入 GC 的安全点。但**程序"不执行"的时候呢？**

线程处于 `Sleep` 或 `Blocked` 状态时，无法响应 JVM 的中断请求"走"到安全点去挂起，JVM 也不可能一直等它被唤醒。这种情况需要**安全区域（Safe Region）**来解决。

**安全区域是指在一段代码片段中，对象的引用关系不会发生变化，在这个区域中的任何位置开始 GC 都是安全的**。可以把它看成被扩展了的安全点。

执行流程：

1. 线程运行到 Safe Region 的代码时，首先标识自己已经进入 Safe Region。
2. 如果这段时间内发生 GC，JVM 会忽略标识为 Safe Region 状态的线程——它本来就不会改引用。
3. 线程即将离开 Safe Region 时，检查 JVM 是否已经完成 GC。完成了就继续运行；没完成就必须等待，直到收到可以安全离开的信号。

一句话：**安全点解决"正在跑的线程在哪停"，安全区域解决"没在跑的线程怎么办"**。两者合起来，才能保证任意时刻都能拿到一份引用关系冻结的快照。

## 再谈引用：四种强度

到此为止，"引用"一直只有一个含义：一个变量指向一个对象。但有些对象我们希望这样处理：**内存还够时保留在内存里，内存紧张时可以被丢掉**。为了描述这类对象，JDK 1.2 之后 Java 扩充了引用的概念，分为四种，**强度依次减弱**：

- 强引用（Strong Reference）
- 软引用（Soft Reference）
- 弱引用（Weak Reference）
- 虚引用（Phantom Reference）

除强引用外，其他三种都在 `java.lang.ref` 包里，开发人员可以直接使用。

![Reference 的继承体系：Soft/Weak/Phantom 都是 public，终结器引用是包内可见](/imgs/jvm/gc-concepts/image-20240109162123406.png)

**Reference 子类中只有终结器引用是包内可见的，其他三种引用类型都是 public**，可以在应用中直接使用。这张图还标出了 `ReferenceQueue`：软、弱、虚三种引用都可以在构造时关联一个队列，对象被回收后引用本身会被放进去，这是"感知回收"的唯一途径。

## 强引用

最传统的引用定义，就是代码里普遍存在的引用赋值，例如 `Object obj = new Object()`。**无论任何情况下，只要强引用关系还存在，垃圾收集器就永远不会回收掉被引用的对象。**

在 Java 中使用 `new` 创建一个对象并赋给变量时，这个变量就是指向该对象的一个强引用。**普通系统 99% 以上都是强引用**，它也是默认的引用类型。

```java
StringBuffer str = new StringBuffer("hello mogublog");
```

![str 是局部变量，指向堆里的 StringBuffer 实例](/imgs/jvm/gc-concepts/image-20240109163009294.png)

此时再执行一个赋值：

```java
StringBuffer str = new StringBuffer("hello mogublog");
StringBuffer str1 = str;
```

![str1 也指向同一个实例，引用计数变成 2](/imgs/jvm/gc-concepts/image-20240109163021254.png)

这时把 `str = null`，堆里那个对象**也不会被回收**，因为还有 `str1` 指向它。

强引用的三个特点：

- 可以直接访问目标对象。
- 所指向的对象在任何时候都不会被系统回收，**虚拟机宁愿抛出 OOM，也不会回收强引用指向的对象**。
- **强引用是造成 Java 内存泄漏的主要原因之一**。

第三条值得展开：正因为强引用不可回收，一个忘记清理的静态集合、一个没关闭的连接，都能把对象永远钉在堆里。所谓"内存泄漏"，绝大多数情况就是"不该留的强引用还在"。

## 软引用

软引用用来描述一些**还有用、但非必需**的对象。**只被软引用关联的对象，在系统将要发生内存溢出异常前，会被列进回收范围进行第二次回收**；如果这次回收后还没有足够内存，才会抛出 OOM。

> 注意，第一次回收指的是回收不可达对象。

软引用通常用来实现**内存敏感的缓存**：高速缓存用的就是软引用。内存够就暂时保留缓存，内存不足时清理掉，既用上了缓存，又不会耗尽内存。

垃圾回收器决定回收软可达对象时，会清理软引用，并可选地把引用存放到引用队列（ReferenceQueue）。**JVM 会尽量让软引用活得久一些，迫不得已才清理**。

一句话概括：**内存足够时不回收软引用可达的对象，内存不够时才回收。**

```java
Object obj = new Object();
SoftReference<Object> sf = new SoftReference<>(obj);
obj = null;   // 必须销毁强引用，否则软引用形同虚设
```

上面最后一行是关键：软引用本身不会阻止回收，但如果还留着强引用，那个对象就永远不会进入"软可达"状态。

### 实测：软引用什么时候失效

```java
byte[] data = new byte[10 * 1024 * 1024];
SoftReference<byte[]> soft = new SoftReference<>(data);
data = null;
System.out.println("before pressure: " + (soft.get() != null ? "kept" : "cleared"));
byte[] hog = new byte[24 * 1024 * 1024];
System.out.println("after  pressure: " + (soft.get() != null ? "kept" : "cleared"));
```

`java -Xmx32m` 下运行：

<div class="run-result">
<p>运行结果</p>
<pre><code>before pressure: kept
alloc ok, hog=25165824
after  pressure: cleared</code></pre>
</div>

32MB 的堆，10MB 的软引用先被保留；再申请 24MB 时，JVM 清掉了软引用，**分配甚至没有抛 OOM**。这就是"第二次回收"的实际效果：牺牲缓存，保住业务。

## 弱引用

> 概括：**发现即回收**。

弱引用也用来描述非必需对象，但**只被弱引用关联的对象只能生存到下一次垃圾收集发生为止**。系统 GC 时，只要发现弱引用，不管堆空间是否充足，都会回收只被弱引用关联的对象。

有一个现实细节：垃圾回收器线程的优先级通常很低，**并不一定能很快发现持有弱引用的对象**，所以弱引用对象可以存在较长时间。但一旦被发现，就是立即回收。

弱引用同样可以指定引用队列，对象被回收时引用入队，通过队列跟踪回收情况。

```java
Object obj = new Object();
WeakReference<Object> wf = new WeakReference<>(obj);
obj = null;
```

**弱引用与软引用的最大不同**：GC 回收时需要判断软引用对象要不要回收（看内存），而弱引用对象**总是被回收**。所以弱引用更容易、更快被回收。

软引用、弱引用都非常适合保存可有可无的缓存数据：内存不足时被回收，不会 OOM；内存充足时可以存在相当长时间，起到加速作用。

### 实测：弱引用一次 GC 就没了

<div class="run-result">
<p>运行结果</p>
<pre><code>weak before gc: [id=1, name=songhk]
weak after  gc: null</code></pre>
</div>

```java
User u = new User(1, "songhk");
WeakReference<User> weak = new WeakReference<>(u);
u = null;
System.out.println("weak before gc: " + weak.get());
System.gc();
Thread.sleep(100);
System.out.println("weak after  gc: " + weak.get());
```

一次 `System.gc()` 之后 `get()` 就返回 `null`，不管堆里有多少空闲。**弱引用是"生命周期到一个 GC 周期为止"最直接的实现**。

`WeakHashMap` 就是它的标准库应用：key 用弱引用持有，key 对象被回收后条目自动消失。用它存图片等缓存，可以在内存不足时及时回收，避免 OOM。

## 虚引用

虚引用（Phantom Reference）也叫"幽灵引用"或"幻影引用"，是**所有引用类型中最弱的一个**。

- 一个对象是否有虚引用，**完全不会决定对象的生命周期**。只持有虚引用，和没有引用几乎一样，随时可能被回收。
- **不能单独使用，也无法通过虚引用获取被引用的对象**。调用 `get()` 永远返回 `null`。
- **为一个对象设置虚引用的唯一目的，是在这个对象被收集器回收时收到一个系统通知**，即跟踪垃圾回收过程。

虚引用必须和引用队列一起使用，创建时必须提供一个引用队列作为参数。GC 准备回收对象时，如果发现它还有虚引用，就会在回收对象后把虚引用加入队列，通知应用。

**由于虚引用可以跟踪对象的回收时间，也可以把一些资源释放操作放在虚引用中执行和记录。**

```java
Object obj = new Object();
ReferenceQueue<Object> queue = new ReferenceQueue<>();
PhantomReference<Object> pf = new PhantomReference<>(obj, queue);
obj = null;
// pf.get() 永远是 null
// 对象被回收后，queue.poll() 能拿到 pf
```

### 实测：get 为 null，回收后入队

<div class="run-result">
<p>运行结果</p>
<pre><code>phantom get   : null
phantom queued: true</code></pre>
</div>

两行分别验证了虚引用的两个特征：`get()` 拿不到对象；对象被回收后，引用进了队列。这也是它作为"回收回调"的全部价值——**你不知道对象什么时候死，但能在它死之后收到通知**。

原稿用虚引用 + `finalize()` + 两次 GC 做过一个更完整的实验，输出是这样的：

<div class="run-result">
<p>运行结果</p>
<pre><code>null
第一次GC操作
调用当前类的finalize方法
obj 不是 null
第二次GC操作
追踪垃圾回收过程：PhantomReferenceTest实例被GC了
obj 是 null</code></pre>
</div>

第一次 GC 时 `finalize()` 把对象重新赋给了静态字段 `obj`，对象**复活**，所以没被回收；第二次 GC 时 `finalize()` 只执行一次（终结器引用已被消费），对象真正被回收，虚引用入队。这段输出把"一次 finalize、最多复活一次"讲完了。

## 终结器引用

它用于实现对象的 `finalize()` 方法，也可以称为终结器引用。**无需手动编码**，内部配合引用队列使用。

GC 时，终结器引用入队。由 Finalizer 线程通过终结器引用找到被引用对象，调用它的 `finalize()` 方法，**第二次 GC 时才回收被引用的对象**。

这就是为什么有 `finalize()` 的对象至少要经历两次 GC 才能被回收：第一次把它从"不可达"变成"待终结"，第二次才真正释放。代价是回收延迟和一条额外的 Finalizer 线程。

`finalize()` 自 JDK 18 起被弃用（JEP 421），JDK 25 默认仍启用但会输出警告。替代方案是 `try-with-resources`、`Cleaner`、`PhantomReference` + 引用队列——**显式释放，加上一种能感知回收的机制**。

## 结论

- 安全点选在方法调用、循环跳转、异常跳转，因为这些位置栈状态清晰；太少会让 GC 等太久，太多会拖慢执行。
- HotSpot 用主动式中断：线程在安全点轮询中断标志，自己被自己挂起。
- 安全区域解决"线程没在跑"的问题：进入时标识，离开时检查 GC 是否完成。
- 强引用不可回收，宁可 OOM；它是内存泄漏最常见的成因。
- 软引用在内存不足时才被回收，适合做缓存；弱引用发现即回收，适合存可有可无的映射。
- 虚引用拿不到对象，只用来在回收后收到通知；终结器引用支撑 `finalize()`，一次终结、最多复活一次。
- 四种引用加起来的含义只有一句：**给 GC 一个依据，判断这个对象有多"舍不得"**。
