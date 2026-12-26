import { Message } from "../../ag-ui";

describe("Import Test", () => {
  it("should import Message type", () => {
    const msg: Message = {
      id: "test",
      role: "user",
      content: "test",
    };
    expect(msg.id).toBe("test");
  });
});