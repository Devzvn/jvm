---
title: 方法区与元空间
section: 运行时数据区
order: 20
description: 永久代为什么被移除、元空间默认上限是多少、常量池和静态变量到底在哪，以及类卸载的三个条件。
published: false
---

方法区存的是“类”本身：字段定义、方法字节码、常量池、注解、父类和接口列表。它和堆的区别不在内容多少，而在生命周期——堆里的对象随引用消失被回收，方法区里的类只有在该类被卸载时才释放。

本文基于 **JDK 25 LTS** 的 HotSpot。`jcmd VM.metaspace` 输出与参数默认值取自本机 `java 17.0.17`（Windows），历史参数值标注为对应版本。

## 方法区是什么

《Java 虚拟机规范》的原文是：“尽管所有的方法区在逻辑上是属于堆的一部分，但一些简单的实现可能不会选择去进行垃圾收集或者进行压缩。”这句话给了实现很大空间。

HotSpot 的处理是把它做成一块**独立于 Java 堆的内存**，早期还有个别名 Non-Heap（非堆），就是为了和堆区分开。

![堆、栈、方法区三者的交互关系](/imgs/jvm/method-area/image-20231230201909180.png)

![一次方法调用里，栈帧、对象、类元数据各自在哪](/imgs/jvm/method-area/image-20230720214553717.png)

![方法区在运行时数据区中的位置](/imgs/jvm/method-area/image-20231230203822935.png)

几条性质：

- 和堆一样，**线程共享**。
- JVM 启动时创建，关闭时释放；物理上可以不连续（逻辑连续）。
- 大小可以固定，也可以扩展。
- **它的大小决定了系统能存多少个类**。类太多就溢出。

溢出的三种典型场景：

- 加载大量第三方 jar 包（依赖膨胀）。
- Tomcat 部署的工程过多（几十个应用共用一个 JVM）。
- 大量动态生成反射类（CGLIB、动态代理、脚本引擎）。

前两种报 `PermGen space`（JDK 7 及以前）或 `Metaspace`（JDK 8 起），第三种在 JDK 8+ 最常见。

![方法区的理解：存类的结构，不存对象实例](/imgs/jvm/method-area/image-20230720220050884.png)

![方法区与堆的分工：一份描述类，一份装对象](/imgs/jvm/method-area/image-20250603224112194.png)

## 从永久代到元空间

| 版本 | 实现 | 位置 | 参数 |
| --- | --- | --- | --- |
| JDK 7 及以前 | 永久代（PermGen） | 堆内 | `-XX:PermSize` / `-XX:MaxPermSize` |
| JDK 8 起 | 元空间（Metaspace） | 本地内存 | `-XX:MetaspaceSize` / `-XX:MaxMetaspaceSize` |
| JRockit、J9 | 无此概念 | — | — |

只有 HotSpot 有永久代。JRockit 和 IBM J9 从来没有这个概念——所以“方法区就是永久代”这个等式从一开始就只在 HotSpot 上成立。

![HotSpot 方法区的演进：永久代 → 元空间](/imgs/jvm/method-area/image-20230720220438068.png)

![JDK 7 与 JDK 8 的分界：字符串常量池和静态变量先搬走，再换掉永久代](/imgs/jvm/method-area/image-20230720222713762.png)

永久代被移除（JEP 122）的原因，用一句话说：**用一个固定上限去装一个大小不可预测的东西**。类元数据的大小和业务对象没有关系，`MaxPermSize` 设小了报 `PermGen space`，设大了又挤占堆。当年这个设计被公认为不是好主意。

元空间的本质没变，还是方法区的实现，区别只在位置：**不在虚拟机管理的内存里，而是用本地内存**。所以它默认不设上限。

![JDK 7 及以前：永久代在堆内，受 -XX:MaxPermSize 限制](/imgs/jvm/method-area/v2-1b123f16cc8f62aae5c339f33ff762a3_720w.jpg)

![JDK 8 以后：元空间移到本地内存，堆里只剩新生代和老年代](/imgs/jvm/method-area/image-20201018133027405.png)

![JDK 8 的内存结构全貌](/imgs/jvm/method-area/v2-b8805cc08d1db81b5c9a2c5ae4e080ad_720w-1605456790392.jpg)

## 设置大小与 OOM

**JDK 7 及以前：**

```bash
-XX:PermSize=20.75m        # 初始值，默认 20.75M
-XX:MaxPermSize=82m        # 上限，32 位默认 64M，64 位默认 82M
```

超过上限报 `OutOfMemoryError: PermGen space`。

**JDK 8 起：**

```bash
-XX:MetaspaceSize=21m            # 初始高水位线，Windows 默认 21M（本机实测 22020096 字节）
-XX:MaxMetaspaceSize=256m        # 上限，默认无限制（本机实测 18446744073709551615，即 2^64-1）
```

`-XX:CompressedClassSpaceSize` 默认 1GB，这是 Class space 的预留上限，和压缩类指针的寻址范围对应。

`MetaspaceSize` 这个名字容易误解。它不是“元空间初始大小”，而是**首次触发元空间 GC 的高水位线**：

1. 元空间用量触及这条线，触发一次 Full GC，顺便卸载没用的类。
2. GC 之后根据释放了多少空间，重新计算下一次的水位线：释放不足就调高，释放过多就调低。
3. 反复触及、反复调整，就会看到多次 Full GC。

所以**设得太低会导致频繁 Full GC**。生产上常把它设成一个偏高的值（比如 256m），让这条线一次跨过去，而不是让它反复调整。

元空间耗尽报：

<div class="run-result">
<p>运行结果</p>
<pre><code>java.lang.OutOfMemoryError: Metaspace</code></pre>
</div>

复现方式是用字节码工具不停生成新类。原稿里的做法是用 ASM 的 `ClassWriter` 循环 `defineClass`：

```java
ClassWriter cw = new ClassWriter(0);
cw.visit(Opcodes.V1_8, Opcodes.ACC_PUBLIC, "Class" + i, null, "java/lang/Object", null);
byte[] code = cw.toByteArray();
loader.defineClass("Class" + i, code, 0, code.length);
```

生成上万个类之后，元空间就会顶到 `MaxMetaspaceSize`（或物理内存）。这段代码有个前提：`defineClass` 是 `ClassLoader` 的 `protected final` 方法，所以测试类必须自己继承 `ClassLoader`（原稿正是 `class OOMTest extends ClassLoader`），在 JDK 8 和 JDK 11+ 上都能这样用。另外它依赖 ASM 生成字节码，要自己加依赖；不想引 ASM 的话，用 `Proxy` 或 CGLIB 批量生成代理类也能达到类似效果。

## OOM 之后怎么查

原稿给的处理顺序，今天依然成立：

1. 用内存分析工具（MAT）看 dump，先分清是**内存泄漏**还是**内存溢出**。
2. 内存泄漏：有大量引用指向不再使用的对象，且这些引用能连到 GC Roots，导致回收不掉。顺着引用链找到“是谁在持有”。
3. 内存溢出：对象确实都还需要活着。这时该检查 `-Xmx`/`-Xms` 与物理内存，看能否调大；同时从代码上找生命周期过长的对象。

分不清这两者，调参就是碰运气：泄漏加内存只是把崩溃推迟，溢出改代码是白费力气。

## 方法区里存什么

对每个加载的类型（class、interface、enum、annotation），方法区保存：

![方法区的内部结构：类型信息、域信息、方法信息、常量池](/imgs/jvm/method-area/image-20231230211602639.png)

![类型信息与常量池在方法区里的组织方式](/imgs/jvm/method-area/image-20231230205853982.png)

**类型信息：**

- 完整有效名称（包名.类名）
- 直接父类的完整有效名（`interface` 和 `Object` 没有父类）
- 修饰符（`public`、`abstract`、`final` 的子集）
- 直接接口的有序列表

**域（Field）信息**，按声明顺序：名称、类型、修饰符（`public`/`private`/`protected`/`static`/`final`/`volatile`/`transient` 的子集）。

**方法（Method）信息**，同样按声明顺序：名称、返回类型、参数数量和类型、修饰符、**字节码**、操作数栈大小、局部变量表大小、异常表。`abstract` 和 `native` 方法没有后四项。

![方法信息：名称、描述符、修饰符，以及 Code 属性里的字节码](/imgs/jvm/method-area/image-20201018135308428.png)

### 类变量与全局常量

静态变量和类关联，随类加载而加载，被所有实例共享。**即使没有实例，也能访问**：

```java
public class MethodAreaTest {
    public static void main(String[] args) {
        Order order = null;
        order.hello();              // 不报 NPE
        System.out.println(order.count);
    }
}

class Order {
    public static int count = 1;
    public static void hello() { System.out.println("Hello!"); }
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>Hello!
1</code></pre>
</div>

`order` 是 `null`，`order.hello()` 却能执行。因为静态方法的调用只看声明类型，不需要实例；编译器会把它编译成 `invokestatic Order.hello`，压根不读 `order` 这个引用。字段 `order.count` 同理。这是 Java 里少数“看起来要 NPE 其实不会”的写法，也说明静态成员属于类而不属于对象。

**全局常量**指 `static final` 修饰的字段。它在**编译期**就被分配到常量池，使用处直接内联成字面量——所以改一个 `public static final` 常量，必须重新编译所有引用它的类，否则用的还是旧值。

这一条和静态变量的区别很关键：

| | 分配时机 | 存在哪 | 修改后是否需要重编调用方 |
| --- | --- | --- | --- |
| `static` 变量 | 类初始化阶段 | 堆（JDK 7 起，作为 Class 对象字段） | 不需要 |
| `static final` 常量 | 编译期 | 常量池 | 需要 |

## 常量池与运行时常量池

class 文件里除了版本、字段、方法、接口，还有一张**常量池表**（Constant Pool Table），存字面量和对类型、域、方法的符号引用。

**为什么需要它？** 字节码指令很短，装不下长字符串、类名、方法签名这类数据，所以把它们集中放在常量池，指令里只存一个索引。看一个只有几行的类：

```java
public class SimpleClass {
    public void sayHello() {
        System.out.println("hello");
    }
}
```

编译出来只有两百多字节，却引用了 `String`、`System`、`PrintStream`、`Object` 等结构。如果每个引用都内联到指令里，字节码会膨胀几倍。

**池里有什么：** 数量值、字符串值、类引用、字段引用、方法引用。

![常量池：字面量与符号引用集中存放](/imgs/jvm/method-area/v2-4e80da47204d96c7637119ea0ff62120_720w.jpg)

```java
Object obj = new Object();
```

<div class="run-result">
<p>运行结果</p>
<pre><code>0: new           #2      // class java/lang/Object
3: dup
4: invokespecial #4      // Method java/lang/Object."&lt;init&gt;":()V</code></pre>
</div>

`#2`、`#4` 就是常量池索引。虚拟机执行时按索引去表里查类名、方法名、参数类型。

**运行时常量池**是它在方法区里的运行时形态：

- 类加载后创建，每个类型一份。
- 通过**索引访问**，和数组一样。
- 内容是编译期字面量 + 运行期解析出来的方法/字段引用（此时已是直接地址，不再是符号）。
- 相对 class 文件常量池，它最重要的特征是**具备动态性**：`String.intern()` 可以在运行期往池里加内容。
- 构造时如果超出方法区容量，抛 `OutOfMemoryError`。

它也常被类比成传统语言的符号表，但内容比符号表丰富——符号表只存名字，它还存字面量和解析后的引用。

![class 文件常量池与运行时常量池：一个是静态表，一个是运行时形态](/imgs/jvm/method-area/image-20250603224636346.png)

## 方法区使用举例

```java
public class MethodAreaDemo {
    public static void main(String[] args) {
        int x = 500;
        int y = 100;
        int a = x / y;
        int b = 50;
        System.out.println(a + b);
    }
}
```

执行过程就是把方法区和栈串起来：

1. `bipush 500` / `istore_1`：500 进操作数栈，再存进局部变量表 slot 1。
2. `bipush 100` / `istore_2`：同样处理 100。
3. `iload_1` / `iload_2` / `idiv`：两个数压回操作数栈，相除得 5。
4. `istore_3`：结果存进 slot 3。
5. `bipush 50`、`iadd`：加上 50，得 55。
6. `getstatic System.out`：从**运行时常量池**取 `System.out` 这个静态字段的引用。
7. `invokevirtual println`：常量池里查方法引用，虚方法分派到 `PrintStream.println`。

第 6、7 步就是方法区参与执行的地方：指令本身只带索引，真实地址在常量池里。

把上面七步逐条画出来。先是把两个数搬进局部变量表：

![bipush 500 把常量压入操作数栈](/imgs/jvm/method-area/image-20201025223645160.png)

![istore_1 存入 slot 1](/imgs/jvm/method-area/image-20201025223757875.png)

![bipush 100 压入第二个操作数](/imgs/jvm/method-area/image-20201025223818099.png)

![istore_2 存入 slot 2](/imgs/jvm/method-area/image-20201025223830367.png)

![iload_1 把 x 取回栈顶](/imgs/jvm/method-area/image-20201025223844717.png)

![iload_2 把 y 也取回栈顶](/imgs/jvm/method-area/image-20201025223900286.png)

两个操作数都到位后做除法，结果落回局部变量表：

![idiv 弹出两个值，把商 5 压回栈](/imgs/jvm/method-area/image-20201025223911462.png)

![istore_3 把 5 存入 slot 3](/imgs/jvm/method-area/image-20201025224020488.png)

![bipush 50 压入加数](/imgs/jvm/method-area/image-20201025224044688.png)

![iadd 得到 55](/imgs/jvm/method-area/image-20201025224056301.png)

![结果存回 slot 3](/imgs/jvm/method-area/image-20201025224125496.png)

最后两步才轮到方法区：指令只带常量池索引，真实地址在池里。

![getstatic 按索引从运行时常量池取 System.out](/imgs/jvm/method-area/image-20201025224319866.png)

![println 的方法引用同样来自常量池](/imgs/jvm/method-area/image-20201025224349737.png)

![invokevirtual 完成虚方法分派](/imgs/jvm/method-area/image-20201025224402784.png)

![输出结果，方法返回](/imgs/jvm/method-area/image-20201025224415381.png)

![整段执行过程中栈、局部变量表、常量池的对应关系](/imgs/jvm/method-area/image-20201025224556017.png)

## 静态变量和字符串常量池在堆里

JDK 7 做了一次搬迁，这是最容易混的一点：

| 内容 | JDK 6 | JDK 7 起 |
| --- | --- | --- |
| 字符串常量池 | 永久代 | 堆 |
| 静态变量 | 永久代 | 堆（作为 `Class` 对象的字段） |
| 类的元数据 | 永久代 | 元空间（JDK 8 起） |

![方法区演进细节：JDK 6 到 JDK 8 的三次变化](/imgs/jvm/method-area/image-20230720223651338.png)

![字符串常量池先搬到堆](/imgs/jvm/method-area/image-20230720223704555.png)

![静态变量随后搬到堆，成为 Class 对象的字段](/imgs/jvm/method-area/image-20230720223720822.png)

![最后永久代整体换成元空间](/imgs/jvm/method-area/image-20230720224102153.png)

原稿用 `jhsdb`（JDK 9 引入）做过验证：一个 `static byte[]`、一个实例字段 `byte[]`、一个方法内局部 `byte[]`，三个对象的数据地址都落在 Eden 区。结论是**只要是对象实例，就一定在堆里分配**；静态变量只是“引用”跟着 Class 对象走，对象实体仍在堆上。

![静态变量存放在哪：引用跟着 Class 对象，数组实体在 Eden](/imgs/jvm/method-area/image-20201025230458272.png)

![静态变量、实例字段、局部变量三者的字节数组地址](/imgs/jvm/method-area/image-20201025230605791.png)

![三个地址都落在 Eden 区的输出](/imgs/jvm/method-area/image-20201025230649972.png)

![换个角度看：永久代里只有类的结构，没有对象数据](/imgs/jvm/method-area/image-20201116003233669.png)

![JDK 7 之后的完整归属图](/imgs/jvm/method-area/v2-9f1fadacb759366529b7fb01310b349e_720w.jpg)

![用 jmap 或 jhsdb 复核对象所在区域](/imgs/jvm/method-area/image-20201025230927345.png)

搬迁的原因是回收效率：字符串常量池内容多、更新频繁，放在只做 Full GC 才清理的永久代里等于长期占用；搬到堆里之后，Young GC 就能回收没人用的字符串。

所以“方法区存常量池”这句话在 JDK 7 之后要加限定：**运行时常量池在方法区，字符串常量池在堆**。前者随类卸载释放，后者随 GC 回收。

## 元空间的实际占用

跑一个最简的 `Hello`：

<div class="run-result">
<p>运行结果</p>
<pre><code>$ jcmd &lt;pid&gt; VM.metaspace
Total Usage - 14 loaders, 708 classes (653 shared):
  Non-Class:   15 chunks,      4.04 MB capacity,  484.00 KB ( 12%) committed,  414.48 KB ( 10%) used
      Class:   16 chunks,    275.00 KB capacity,   83.00 KB ( 30%) committed,   30.45 KB ( 11%) used
       Both:   31 chunks,      4.30 MB capacity,  567.00 KB ( 13%) committed,  444.93 KB ( 10%) used

Virtual space:
  Non-class space:       64.00 MB reserved,     512.00 KB ( &lt;1%) committed
      Class space:        1.00 GB reserved,     128.00 KB ( &lt;1%) committed</code></pre>
</div>

**708 个类只用 445KB。** 空跑的应用加载七百多个类（`java.base` 的核心类），元数据合计不到半兆。所以元空间本身不占多少内存，出问题一定是“类太多”。

**分成 Class 和 Non-Class 两部分。** Class space 只放 `InstanceKlass` 这类“类的类”结构，Non-Class space 放方法字节码、常量池、注解。分开的原因是 Class space 要被压缩类指针寻址，必须连续且从固定地址开始。

**Class space 预留 1GB，只提交 128KB。** 预留（reserved）是虚拟地址，不占物理内存；提交（committed）才占。1GB 来自 `-XX:CompressedClassSpaceSize` 的默认值。

**chunk 是分配单位。** 元空间不按对象分配，而是按 chunk 向操作系统要，大小从 1KB 到 16MB 分档。日志里的 `15 chunks` 就是这个。类卸载后空出的位置可以复用。

## 方法区的垃圾回收

“方法区没有 GC”是错的。《规范》只是说**不要求**虚拟机在方法区实现回收，实际收集器大多支持（JDK 11 时期的 ZGC 就不支持类卸载）。

方法区的回收分两部分：

**1. 常量池中废弃的常量。** 池里存字面量和符号引用，符号引用包括类的全限定名、字段的名称和描述符、方法的名称和描述符。判定很简单：**只要这个常量没有被任何地方引用，就可以回收**。和回收堆对象类似。

**2. 不再使用的类。** 条件苛刻得多，必须同时满足：

- 该类的所有实例都已被回收（堆里不存在该类及其子类的实例）。
- **加载该类的类加载器已被回收**。
- 该类对应的 `java.lang.Class` 对象没有被任何地方引用（不能通过反射访问它的方法）。

三条里第二条是门槛：类跟着类加载器走，只要加载器活着，它加载的所有类都不会卸载。这也是为什么热部署、OSGi、JSP 重加载这类场景一定要换新的类加载器，并且要确认旧加载器没有残留引用——一处静态缓存就能让整个加载器连同几百个类一起泄漏。

注意“被允许”不等于“必然发生”。是否回收由虚拟机决定，HotSpot 提供 `-Xnoclassgc` 参数可以关闭类回收。

```bash
-Xnoclassgc                  # 禁止类卸载
-verbose:class               # 打印类加载/卸载
-Xlog:class+unload=info      # 新式日志，只打卸载
```

<div class="run-result">
<p>运行结果</p>
<pre><code>[0.312s][info][class,unload] unloading class SameName 0x00000008000c4400</code></pre>
</div>

类卸载发生在 Full GC 或并发标记的特定阶段，频率远低于对象回收。所以“元空间一直涨”通常不是回收不及时，而是确实有类在被持续创建。

## 和堆的对比

![堆与方法区的分工总结](/imgs/jvm/method-area/image-20230720213708604.png)

| 维度 | 堆 | 元空间 |
| --- | --- | --- |
| 位置 | Java 堆（受 `-Xmx`） | 本地内存（受物理内存/容器） |
| 分配单位 | TLAB / region | chunk（1KB~16MB 分档） |
| 回收单位 | 对象 | 类（连同其类加载器） |
| 默认上限 | 物理内存 1/4 | 无限制 |
| 典型 OOM 原因 | 对象泄漏、缓存无界 | 动态生成类、类加载器泄漏 |
| OOM 文案 | `Java heap space` | `Metaspace` |

这张表能回答一个高频问题：“为什么 `-Xmx` 调大了还是 OOM？”——因为报的是 `Metaspace`，它根本不受 `-Xmx` 管。

## 几个常见追问

**为什么 JDK 8 要把永久代换成元空间？** 容量难估；永久代和堆共享地址空间，互相挤占；调优参数（`MaxPermSize`）基本靠猜。换成元空间后，类元数据用本地内存，堆的预算和类的预算彻底分开。

**`MetaspaceSize` 是初始大小吗？** 不是，是首次触发元空间 GC 的高水位线。设低了会频繁 Full GC。

**字符串常量池在哪？** 堆。JDK 7 从永久代搬过来的，这样 Young GC 就能回收没用的字符串。

**静态变量在哪？** 引用作为 `Class` 对象的字段在堆里，它指向的对象实体也在堆里。

**方法区会被回收吗？** 会，回收废弃常量和不再使用的类，但类卸载条件苛刻，频率远低于对象回收。
